def test_tmp_path_entrega_directorio_vacio(tmp_path):
    assert tmp_path.is_dir()
    assert list(tmp_path.iterdir()) == []
