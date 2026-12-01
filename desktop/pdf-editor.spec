# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec — builds 'PDF Text Editor.app'."""

from pathlib import Path

project_dir = Path(SPECPATH).parent
desktop_dir = project_dir / "desktop"

a = Analysis(
    [str(desktop_dir / "launcher.py")],
    pathex=[str(project_dir)],
    binaries=[],
    datas=[
        (str(project_dir / "templates"), "templates"),
        (str(project_dir / "static"), "static"),
    ],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "numpy", "PIL", "pytest"],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PDF Text Editor",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="PDF Text Editor",
)

app = BUNDLE(
    coll,
    name="PDF Text Editor.app",
    icon=str(desktop_dir / "icon.icns"),
    bundle_identifier="com.pdfeditor.desktop",
    version="1.0.0",
    info_plist={
        "CFBundleName": "PDF Text Editor",
        "CFBundleDisplayName": "PDF Text Editor",
        "CFBundleShortVersionString": "1.0.0",
        "CFBundleVersion": "1.0.0",
        "NSHighResolutionCapable": True,
        # Menu-bar app: no Dock icon, quit from the "PDF" menu bar item.
        "LSUIElement": True,
    },
)
