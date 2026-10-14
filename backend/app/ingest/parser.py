"""Bounded text-only extraction. No URLs are fetched or attachments executed."""

from dataclasses import dataclass
from datetime import UTC, datetime
from email import policy
from email.parser import BytesParser
from email.utils import parsedate_to_datetime

MAX_BYTES = 256 * 1024


class ImportProblem(ValueError):
    def __init__(self, detail: str, status: int = 422):
        self.detail = detail
        self.status = status


@dataclass
class ParsedText:
    text: str
    observed_at: datetime | None
    sender: str | None
    recipient: str | None
    subject: str | None
    warnings: list[str]


def parse_document(raw: bytes, source: str) -> ParsedText:
    if source not in {"txt", "eml"}:
        raise ImportProblem("Only EML and TXT are supported", 415)
    if not raw or not raw.strip():
        raise ImportProblem("Document is empty")
    if len(raw) > MAX_BYTES:
        raise ImportProblem("Document exceeds 256 KiB", 413)
    if b"\x00" in raw:
        raise ImportProblem("Binary or NUL-containing documents are not supported", 415)
    warnings = []
    if source == "txt":
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeError as exc:
            raise ImportProblem("TXT must use UTF-8", 415) from exc
        if not text.strip():
            raise ImportProblem("Decoded text is empty")
        return ParsedText(
            text.replace("\r\n", "\n").replace("\r", "\n"), None, None, None, None,
            ["TXT has no verified time or subject identity"],
        )

    # Limit adversarial MIME nesting before the recursive stdlib parser runs.
    if raw.lower().count(b"content-type:") > 80:
        raise ImportProblem("Too many MIME parts", 413)
    try:
        message = BytesParser(policy=policy.default).parsebytes(raw)
        if not message.keys():
            raise ImportProblem("EML must contain a message header")
        if message.defects:
            warnings.append("Message has parser defects; inspect the original")

        def first_plain(part):
            if part.get_content_disposition() == "attachment" or part.get_filename():
                return None
            if part.get_content_maintype() == "message":
                return None  # Do not promote forwarded/attached messages into the outer body.
            if part.is_multipart():
                for child in part.iter_parts():
                    found = first_plain(child)
                    if found is not None:
                        return found
                return None
            return part if part.get_content_type() == "text/plain" else None

        body = first_plain(message)
        if body is None:
            raise ImportProblem("No supported plain-text body; HTML-only mail is not supported", 415)
        payload = body.get_payload(decode=True)
        if payload is None:
            raise ImportProblem("Message body could not be decoded")
        text = payload.decode(body.get_content_charset() or "ascii")
        if body.defects and body is not message:
            warnings.append("Body has parser defects; inspect the original")
        if message.is_multipart():
            warnings.append("Only the first non-attachment plain-text body is extracted; other parts are omitted")
        observed_at = None
        dates = message.get_all("Date", [])
        if len(dates) == 1:
            try:
                parsed = parsedate_to_datetime(str(dates[0]))
                if parsed.tzinfo is not None:
                    observed_at = parsed.astimezone(UTC)
            except (ValueError, TypeError, OverflowError):
                pass
        if observed_at is None:
            warnings.append("Missing, ambiguous or invalid Date header; time is unknown")
        else:
            warnings.append("Date header is unverified; it does not prove receipt or effective time")
        headers = {}
        for name in ("From", "To", "Subject"):
            values = message.get_all(name, [])
            headers[name] = str(values[0])[:2000] if len(values) == 1 else None
            if len(values) > 1:
                warnings.append(f"Multiple {name} headers; value omitted")
    except ImportProblem:
        raise
    except (ValueError, LookupError, UnicodeError, RecursionError, TypeError) as exc:
        raise ImportProblem("Message format or character encoding is unsupported", 415) from exc
    if not text.strip() or "\x00" in text:
        raise ImportProblem("Decoded text is empty or contains NUL")
    return ParsedText(
        text.replace("\r\n", "\n").replace("\r", "\n"), observed_at,
        headers["From"], headers["To"], headers["Subject"], warnings,
    )
