import pytest


@pytest.fixture
def directorio_ejemplo(tmp_path):
    """Directorio temporal vacío para los tests de ejemplo."""
    return tmp_path
