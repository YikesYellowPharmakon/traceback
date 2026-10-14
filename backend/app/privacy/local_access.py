"""Optional loopback access gate; independent from outbound-plan authorization."""

import hashlib
import hmac
import os
import re
import secrets
import time
from pathlib import Path
from urllib.parse import parse_qs

from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse

COOKIE = 'traceback_local_session'
LIFETIME = 8 * 60 * 60
TOKEN_PATTERN = re.compile(r'[0-9a-f]{64}')
HEADERS = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    # no-referrer makes browser form POST Origin null; keep the same-origin CSRF signal.
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
}


def page(message='', *, unlocked=False, status=200):
    # Messages are fixed server strings. Never render a submitted token or redirect target.
    form = ('<form action="/local/lock" method="post"><button>Lock this browser</button></form>' if unlocked else
            '<form action="/local/unlock" method="post"><label for="token">Local access token</label>'
            '<input id="token" name="token" type="password" required maxlength="64" autocomplete="off">'
            '<button>Unlock Traceback</button></form>')
    return HTMLResponse('<!doctype html><html lang="en"><meta charset="utf-8">'
                        '<meta name="viewport" content="width=device-width, initial-scale=1">'
                        '<title>Traceback local access</title><style>'
                        'body{font:18px system-ui;max-width:32rem;margin:12vh auto;padding:24px;background:#f5f4ef;color:#172321}'
                        'input,button{display:block;box-sizing:border-box;width:100%;padding:14px;margin:12px 0;font:inherit}'
                        'button{background:#173e35;color:white;border:0;border-radius:6px}a{color:#173e35}'
                        '</style><main><h1>' + ('Traceback is unlocked' if unlocked else 'Unlock Traceback') + '</h1>'
                        '<p>Access is limited to this local instance. Unlocking does not approve cloud calls.</p>'
                        '<p role="status">' + message + '</p>' + form +
                        ('<a href="/">Return to workspace</a>' if unlocked else '') + '</main></html>',
                        status_code=status, headers=HEADERS)


class LocalAccess:
    def __init__(self, token: str, clock=time.monotonic):
        self._token_hash = hashlib.sha256(token.encode()).digest()
        self._sessions: dict[str, float] = {}
        self._clock = clock

    @classmethod
    def from_env(cls, preview=False):
        filename = os.environ.get('TRACEBACK_LOCAL_TOKEN_FILE')
        if not filename:
            return None
        if preview:
            raise RuntimeError('local_access_incompatible_with_public_preview')
        try:
            with Path(filename).open('rb') as source:
                raw = source.read(67)
                token = raw.strip().decode('ascii')
        except (OSError, UnicodeError):
            raise RuntimeError('local_access_token_unavailable') from None
        if len(raw) > 66 or not TOKEN_PATTERN.fullmatch(token):
            raise RuntimeError('local_access_token_invalid')
        return cls(token)

    def token_matches(self, supplied):
        return bool(TOKEN_PATTERN.fullmatch(supplied)) and hmac.compare_digest(
            self._token_hash, hashlib.sha256(supplied.encode()).digest())

    def authenticated(self, request: Request):
        self._sessions = {key: expiry for key, expiry in self._sessions.items() if expiry > self._clock()}
        bearer = request.headers.get('authorization', '')
        if bearer.startswith('Bearer ') and self.token_matches(bearer[7:]):
            return True
        cookie = request.cookies.get(COOKIE, '')
        if not TOKEN_PATTERN.fullmatch(cookie):
            return False
        return hashlib.sha256(cookie.encode()).hexdigest() in self._sessions

    async def boundary(self, request: Request):
        path = request.url.path
        if path == '/api/health' and request.method in {'GET', 'HEAD'}:
            return JSONResponse({'status': 'ok'}, headers=HEADERS)
        authenticated = self.authenticated(request)
        if path == '/local/unlock':
            if request.method == 'GET':
                return page(unlocked=authenticated)
            if request.method != 'POST':
                return JSONResponse({'detail': 'Method not allowed'}, 405, headers=HEADERS)
            if request.headers.get('content-type', '').split(';')[0] != 'application/x-www-form-urlencoded':
                return JSONResponse({'detail': 'Form content required'}, 415, headers=HEADERS)
            raw = bytearray()
            async for chunk in request.stream():
                if len(raw) + len(chunk) > 256:
                    return JSONResponse({'detail': 'Unlock form too large'}, 413, headers=HEADERS)
                raw.extend(chunk)
            try:
                fields = parse_qs(raw.decode('ascii'), strict_parsing=True, max_num_fields=1)
            except (UnicodeError, ValueError):
                fields = {}
            if set(fields) != {'token'} or not self.token_matches(fields['token'][0]):
                return page('Access token was not accepted.', status=401)
            # Bounded process-local sessions; oldest session expires when the limit is reached.
            if len(self._sessions) >= 64:
                self._sessions.pop(next(iter(self._sessions)))
            session = secrets.token_hex(32)
            self._sessions[hashlib.sha256(session.encode()).hexdigest()] = self._clock() + LIFETIME
            response = RedirectResponse('/', status_code=303, headers=HEADERS)
            response.set_cookie(COOKIE, session, max_age=LIFETIME, httponly=True, samesite='strict',
                                secure=request.url.scheme == 'https', path='/')
            return response
        if path == '/local/lock' and request.method == 'POST':
            cookie = request.cookies.get(COOKIE, '')
            self._sessions.pop(hashlib.sha256(cookie.encode()).hexdigest(), None)
            response = RedirectResponse('/local/unlock', status_code=303, headers=HEADERS)
            response.delete_cookie(COOKIE, path='/')
            return response
        if authenticated:
            return None
        if request.method == 'GET' and path == '/':
            return RedirectResponse('/local/unlock', status_code=303, headers=HEADERS)
        return JSONResponse({'detail': 'Local authentication required'}, status_code=401, headers=HEADERS)
