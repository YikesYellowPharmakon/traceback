"""UI capability facts, without credentials or optimistic readiness claims."""

from app.domain.models import ProviderCapability, RuntimeCapabilities
from app.providers.transport import ProviderConfig


def capabilities(config: ProviderConfig, preview: bool = False, hosted: bool = False) -> RuntimeCapabilities:
    if preview:
        return RuntimeCapabilities(
            mode='public_synthetic_preview', goal_writes=False, evidence_import=False,
            persistent_storage=False, cloud_enabled=False,
            providers=[ProviderCapability(provider=name, configured=False, preview_available=False, dispatch_enabled=False)
                       for name in ('nebius', 'tavily')],
            warning='Read-only public fixtures. Imports, saved changes and provider calls are unavailable.',
        )
    model = config.model.startswith('nvidia/')
    if hosted:
        configured = {'nebius': config.is_configured('nebius') and model, 'tavily': config.is_configured('tavily')}
        return RuntimeCapabilities(
            mode='hosted_demo', goal_writes=True, evidence_import=False, persistent_storage=True,
            cloud_enabled=config.enabled,
            providers=[ProviderCapability(provider=name, configured=configured[name], preview_available=configured[name],
                       dispatch_enabled=config.enabled and configured[name]) for name in ('nebius', 'tavily')],
            warning='Public demo: a private workspace for this browser, simulated synthetic mail only, real NVIDIA '
                    'Nemotron and Tavily calls under daily limits. Do not enter personal data. Nothing is sent to companies.',
        )
    configured = {'nebius': config.is_configured('nebius') and model, 'tavily': config.is_configured('tavily')}
    return RuntimeCapabilities(
        mode='local_synthetic', goal_writes=True, evidence_import=True, persistent_storage=True,
        cloud_enabled=config.enabled,
        providers=[ProviderCapability(provider=name, configured=configured[name],
                   preview_available=model if name == 'nebius' else True,
                   dispatch_enabled=config.enabled and configured[name]) for name in ('nebius', 'tavily')],
        warning='Synthetic development only. Configuration does not prove provider availability. '
                'Every dispatch requires a separately approved plan; runtime network isolation is not verified.',
    )
