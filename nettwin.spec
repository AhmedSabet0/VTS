# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_submodules
import os
import sys
from PyInstaller.utils.hooks import collect_all

datas = [('web', 'web'), ('web3d', 'web3d'), ('topology', 'topology')]
if os.path.isfile('remote_auth.json'):
    datas.append(('remote_auth.json', '.'))
binaries = []
hiddenimports = ['dotenv', 'python_multipart']
hiddenimports += collect_submodules('pyasn1')
hiddenimports += collect_submodules('uvicorn')
hiddenimports += collect_submodules('fastapi')
hiddenimports += collect_submodules('starlette')
hiddenimports += collect_submodules('sqlalchemy')
hiddenimports += collect_submodules('aiosqlite')
hiddenimports += collect_submodules('asyncpg')
hiddenimports += collect_submodules('cryptography')
hiddenimports += collect_submodules('httpx')
hiddenimports += collect_submodules('httpcore')
hiddenimports += collect_submodules('anyio')
hiddenimports += collect_submodules('aiosmtplib')
hiddenimports += collect_submodules('icmplib')
tmp_ret = collect_all('pysnmp')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]


a = Analysis(
    ['launcher.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='nettwin',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    icon=['app.ico'] if sys.platform.startswith('win') else None,
    entitlements_file=None,
)
