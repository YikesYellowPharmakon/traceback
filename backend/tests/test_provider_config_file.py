import pytest
from app.providers.config_file import load_provider_config
from app.providers.transport import ProviderFailure


def config(tmp_path, text):
    path = tmp_path / 'providers.env'
    path.write_text(text)
    path.chmod(0o600)
    return path


def test_private_config_defaults_off_and_hides_keys(tmp_path):
    path = config(tmp_path, '# synthetic only\nNEBIUS_API_KEY="synthetic-secret"\nNEBIUS_MODEL=nvidia/test\nTAVILY_API_KEY=\n')
    result = load_provider_config(path)
    assert result.nebius_key == 'synthetic-secret'
    assert result.model == 'nvidia/test'
    assert not result.enabled
    assert 'synthetic-secret' not in repr(result)
    assert load_provider_config(path, enabled=True).enabled


@pytest.mark.parametrize('text', [
    'NEBIUS_API_KEY=synthetic\nNEBIUS_API_KEY=duplicate',
    'TRACEBACK_CLOUD_ENABLED=1', 'NEBIUS_API_KEY=$(whoami)',
    'NEBIUS_API_KEY="unclosed', 'NEBIUS_API_KEY=synthetic secret',
    'NEBIUS_API_KEY=' + 'x' * 8192,
])
def test_rejects_invalid_content_without_echo(tmp_path, text):
    with pytest.raises(ProviderFailure) as error:
        load_provider_config(config(tmp_path, text))
    assert error.value.code == 'provider_config_file_invalid'
    assert str(error.value) == 'provider_config_file_invalid'


def test_rejects_shared_file_and_symlink(tmp_path):
    path = config(tmp_path, 'NEBIUS_API_KEY=synthetic')
    path.chmod(0o644)
    with pytest.raises(ProviderFailure):
        load_provider_config(path)
    path.chmod(0o600)
    link = tmp_path / 'link'
    link.symlink_to(path)
    with pytest.raises(ProviderFailure):
        load_provider_config(link)
