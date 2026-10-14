"""Public preview is a fixed fixture view, never a view of the local database."""

from starlette.responses import JSONResponse

from app.privacy.capabilities import capabilities
from app.providers.transport import ProviderConfig

PREVIEW_GOAL = {
    'id': '00000000-0000-4000-8000-000000000001', 'version': 1,
    'company': 'Example Shop (synthetic preview)', 'account_ref': 'synthetic-preview-account',
    'stop_scope': ['Marketing emails'], 'preserve_scope': ['Account access', 'Order receipts', 'Security notices'],
    'allowed_sources': [], 'created_at': '2026-09-14T00:00:00Z',
}


def preview_response(request):
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Traceback-Mode': 'public-synthetic-preview'}
    path = request.url.path
    if request.method != 'GET':
        return JSONResponse({'detail': 'Public preview is read-only. Use the local app for imports and saved goals.'},
                            status_code=403, headers=headers)
    if path == '/api/capabilities':
        return JSONResponse(capabilities(ProviderConfig(), preview=True).model_dump(), headers=headers)
    if path == '/api/health':
        return JSONResponse({'status': 'ok', 'stage': 'public_synthetic_preview', 'cloud': 'disabled'}, headers=headers)
    if path == '/api/goals':
        try:
            limit, offset = int(request.query_params.get('limit', 50)), int(request.query_params.get('offset', 0))
            if not 1 <= limit <= 100 or offset < 0:
                raise ValueError
        except ValueError:
            return JSONResponse({'detail': 'Invalid pagination'}, status_code=422, headers=headers)
        return JSONResponse([PREVIEW_GOAL] if offset == 0 else [], headers=headers)
    if path == '/api/goals/' + PREVIEW_GOAL['id']:
        return JSONResponse(PREVIEW_GOAL, headers=headers)
    return JSONResponse({'detail': 'Not available in public preview'}, status_code=404, headers=headers)
