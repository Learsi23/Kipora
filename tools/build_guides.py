# -*- coding: utf-8 -*-
"""Genera las guías PDF de Kipora.   Uso: python tools/build_guides.py <carpeta de Kipora>"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import guia_construccion, guia_fase2, guia_fase2_parte2, guia_fase2_parte3, guia_fase3_parte1, guia_fase3_parte2, guia_fase3_parte3, guia_fase3_parte4, guia_fase4, guia_fase5, guia_piloto, guia_uso

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
guia_construccion.build(root, root / "docs" / "Kipora_Fase1_Guia_Construccion.pdf")
guia_fase2.build(root, root / "docs" / "Kipora_Fase2_Parte1_Guia_Construccion.pdf")
guia_fase2_parte2.build(root, root / "docs" / "Kipora_Fase2_Parte2_Guia_Construccion.pdf")
guia_fase2_parte3.build(root, root / "docs" / "Kipora_Fase2_Parte3_Guia_Construccion.pdf")
guia_fase3_parte1.build(root, root / "docs" / "Kipora_Fase3_Parte1_Guia_Construccion.pdf")
guia_fase3_parte2.build(root, root / "docs" / "Kipora_Fase3_Parte2_Guia_Construccion.pdf")
guia_fase3_parte3.build(root, root / "docs" / "Kipora_Fase3_Parte3_Guia_Construccion.pdf")
guia_fase3_parte4.build(root, root / "docs" / "Kipora_Fase3_Parte4_Guia_Construccion.pdf")
guia_fase4.build(root, root / "docs" / "Kipora_Fase4_Guia.pdf")
guia_fase5.build(root, root / "docs" / "Kipora_Fase5_Guia.pdf")
guia_piloto.build(root, root / "docs" / "Kipora_Proyecto_Piloto.pdf")
guia_uso.build(root, root / "docs" / "Kipora_Guia_de_Uso.pdf")
