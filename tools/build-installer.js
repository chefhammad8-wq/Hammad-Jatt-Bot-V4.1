'use strict';

/*
 * Builds the Windows installer (.exe) for Hammad Jatt Bot V4.1.
 *
 * - Stages a self-contained Electron application (bundled runtime/electron + this project's backend and dashboard).
 * - Compiles a per-user NSIS installer with the cached makensis.exe (no admin rights needed).
 * - Output: dist/HammadJattBot-V<major.minor>-Setup.exe (e.g. HammadJattBot-V4.1-Setup.exe)
 *
 * Usage: runtime\node.exe tools\build-installer.js [--keep-stage]
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_NAME = pkg.productName || 'Hammad Jatt Bot V4.1';
const APP_VERSION = pkg.version || '4.1.0';
const APP_EXE = 'HammadJattBot.exe';
const APP_ID = 'HammadJattBotV4';
const APP_PUBLISHER = 'Hammad Jatt Bot';
const ELECTRON_DIR = path.join(ROOT, 'runtime', 'electron');
const BUILD_DIR = path.join(ROOT, 'build', 'installer');
const STAGE_DIR = path.join(BUILD_DIR, 'app');
const APP_DIR = path.join(STAGE_DIR, 'resources', 'app');
const NSI_FILE = path.join(BUILD_DIR, 'installer.nsi');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_FILE = path.join(DIST_DIR, 'HammadJattBot-V' + String(APP_VERSION).split('.').slice(0, 2).join('.') + '-Setup.exe');
const REQUIRED_DIRS = ['backend', 'database', 'services', 'chrome', 'ipc', 'utils'];
const DOC_FILES = [
  'README.txt', 'README.md', 'BACKEND_SETUP.md', 'API_DOCUMENTATION.md', 'DATABASE_DOCUMENTATION.md',
  'SETUP_OFFICIAL_AUTH.md', 'PHASE2_REPORT.md', 'WINDOWS10_COMPATIBILITY.md'
];

function log(msg) { console.log('[build-installer] ' + msg); }

function findMakensis() {
  const candidates = [];
  if (process.env.MAKENSIS) candidates.push(process.env.MAKENSIS);
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const cache = path.join(local, 'electron-builder', 'Cache');
    let entries = [];
    try { entries = fs.readdirSync(cache, { withFileTypes: true }); } catch (e) {}
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^nsis-/i.test(entry.name)) continue;
      const base = path.join(cache, entry.name);
      const direct = [path.join(base, 'Bin', 'makensis.exe'), path.join(base, 'makensis.exe')];
      candidates.push.apply(candidates, direct);
      let subs = [];
      try { subs = fs.readdirSync(base, { withFileTypes: true }); } catch (e) {}
      for (const sub of subs) {
        if (!sub.isDirectory()) continue;
        candidates.push(path.join(base, sub.name, 'Bin', 'makensis.exe'));
        candidates.push(path.join(base, sub.name, 'makensis.exe'));
      }
    }
  }
  return candidates.find(p => {
    try { return fs.statSync(p).isFile() && fs.statSync(p).size > 100000; } catch (e) { return false; }
  }) || null;
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function prepareStaging() {
  if (!fs.existsSync(path.join(ELECTRON_DIR, 'electron.exe'))) {
    throw new Error('Bundled Electron runtime not found at ' + ELECTRON_DIR);
  }
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  log('Copying bundled Electron runtime...');
  fs.cpSync(ELECTRON_DIR, STAGE_DIR, {
    recursive: true,
    filter: src => !src.replace(/\\/g, '/').endsWith('/resources/default_app.asar')
  });
  const srcExe = path.join(STAGE_DIR, 'electron.exe');
  const dstExe = path.join(STAGE_DIR, APP_EXE);
  if (!fs.existsSync(srcExe)) throw new Error('Staged Electron runtime is missing electron.exe');
  fs.renameSync(srcExe, dstExe);

  log('Copying application files...');
  fs.mkdirSync(APP_DIR, { recursive: true });
  for (const dir of REQUIRED_DIRS) {
    const src = path.join(ROOT, dir);
    if (!fs.existsSync(src)) throw new Error('Missing application folder: ' + dir);
    fs.cpSync(src, path.join(APP_DIR, dir), { recursive: true });
  }
  for (const page of ['index.html', 'task-window.html', 'connection-window.html']) {
    const src = path.join(ROOT, page);
    if (!fs.existsSync(src)) throw new Error('Missing application page: ' + page);
    fs.copyFileSync(src, path.join(APP_DIR, page));
  }
  const appPkg = {
    name: pkg.name,
    productName: APP_NAME,
    version: APP_VERSION,
    private: true,
    description: pkg.description,
    main: pkg.main
  };
  fs.writeFileSync(path.join(APP_DIR, 'package.json'), JSON.stringify(appPkg, null, 2) + '\n');
  for (const file of DOC_FILES) {
    const src = path.join(ROOT, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(APP_DIR, file));
  }
}

function nsisQuote(value) {
  return String(value).replace(/"/g, '""');
}

function writeNsisScript(makensisPath) {
  const sizeKb = Math.max(1, Math.round(dirSizeBytes(STAGE_DIR) / 1024));
  const versionParts = String(APP_VERSION).split('.').map(n => parseInt(n, 10) || 0);
  while (versionParts.length < 4) versionParts.push(0);
  const nsis = [
    'Unicode true',
    '!include "MUI2.nsh"',
    '!include "LogicLib.nsh"',
    '',
    '!define APP_NAME "' + nsisQuote(APP_NAME) + '"',
    '!define APP_EXE "' + APP_EXE + '"',
    '!define APP_VERSION "' + APP_VERSION + '"',
    '!define APP_PUBLISHER "' + nsisQuote(APP_PUBLISHER) + '"',
    '!define APP_ID "' + APP_ID + '"',
    '!define APP_REG_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP_ID}"',
    '!define STAGE_DIR "' + nsisQuote(STAGE_DIR) + '"',
    '!define ESTIMATED_SIZE ' + sizeKb,
    '',
    'Name "${APP_NAME}"',
    'OutFile "' + nsisQuote(OUT_FILE) + '"',
    'InstallDir "$LOCALAPPDATA\\Programs\\HammadJattBot"',
    'InstallDirRegKey HKCU "${APP_REG_KEY}" "InstallLocation"',
    'RequestExecutionLevel user',
    'SetCompressor /SOLID lzma',
    'BrandingText "${APP_NAME} Setup"',
    'VIProductVersion "' + versionParts.slice(0, 4).join('.') + '"',
    'VIAddVersionKey "ProductName" "${APP_NAME}"',
    'VIAddVersionKey "ProductVersion" "${APP_VERSION}"',
    'VIAddVersionKey "FileVersion" "${APP_VERSION}"',
    'VIAddVersionKey "FileDescription" "${APP_NAME} Installer"',
    'VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"',
    'VIAddVersionKey "LegalCopyright" "${APP_PUBLISHER}"',
    '',
    '!insertmacro MUI_PAGE_WELCOME',
    '!insertmacro MUI_PAGE_DIRECTORY',
    '!insertmacro MUI_PAGE_INSTFILES',
    '!define MUI_FINISHPAGE_RUN "$INSTDIR\\${APP_EXE}"',
    '!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APP_NAME}"',
    '!insertmacro MUI_PAGE_FINISH',
    '',
    '!insertmacro MUI_UNPAGE_CONFIRM',
    '!insertmacro MUI_UNPAGE_INSTFILES',
    '!insertmacro MUI_UNPAGE_FINISH',
    '',
    '!insertmacro MUI_LANGUAGE "English"',
    '',
    'Section "Install ${APP_NAME}" SecInstall',
    '  SectionIn RO',
    '  SetShellVarContext current',
    '  SetOutPath "$INSTDIR"',
    '  File /r "${STAGE_DIR}\\*"',
    '  CreateDirectory "$SMPROGRAMS\\${APP_NAME}"',
    '  CreateShortCut "$SMPROGRAMS\\${APP_NAME}\\${APP_NAME}.lnk" "$INSTDIR\\${APP_EXE}" "" "$INSTDIR\\${APP_EXE}" 0',
    '  CreateShortCut "$DESKTOP\\${APP_NAME}.lnk" "$INSTDIR\\${APP_EXE}" "" "$INSTDIR\\${APP_EXE}" 0',
    '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayName" "${APP_NAME}"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayVersion" "${APP_VERSION}"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "Publisher" "${APP_PUBLISHER}"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "DisplayIcon" "$INSTDIR\\${APP_EXE}"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "InstallLocation" "$INSTDIR"',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "UninstallString" \'"$INSTDIR\\Uninstall.exe"\'',
    '  WriteRegStr HKCU "${APP_REG_KEY}" "QuietUninstallString" \'"$INSTDIR\\Uninstall.exe" /S\'',
    '  WriteRegDWORD HKCU "${APP_REG_KEY}" "NoModify" 1',
    '  WriteRegDWORD HKCU "${APP_REG_KEY}" "NoRepair" 1',
    '  WriteRegDWORD HKCU "${APP_REG_KEY}" "EstimatedSize" ${ESTIMATED_SIZE}',
    'SectionEnd',
    '',
    'Section "Uninstall"',
    '  SetShellVarContext current',
    '  SetOutPath "$TEMP"',
    '  Delete "$DESKTOP\\${APP_NAME}.lnk"',
    '  Delete "$SMPROGRAMS\\${APP_NAME}\\${APP_NAME}.lnk"',
    '  RMDir "$SMPROGRAMS\\${APP_NAME}"',
    '  ; Only the application install folder is removed. User data under %APPDATA% is left untouched.',
    '  StrCpy $R0 0',
    '  ${Do}',
    '    RMDir /r "$INSTDIR"',
    '    ${IfNot} ${FileExists} "$INSTDIR\\*.*"',
    '      ${ExitDo}',
    '    ${EndIf}',
    '    Sleep 1000',
    '    IntOp $R0 $R0 + 1',
    '  ${LoopWhile} $R0 < 15',
    '  DeleteRegKey HKCU "${APP_REG_KEY}"',
    'SectionEnd',
    ''
  ].join('\r\n');
  fs.writeFileSync(NSI_FILE, '\uFEFF' + nsis, 'utf8');
  return { sizeKb, makensisPath };
}

function main() {
  const keepStage = process.argv.includes('--keep-stage');
  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  const makensis = findMakensis();
  if (!makensis) {
    console.error('[build-installer] NSIS compiler (makensis.exe) was not found. Install NSIS 3.x or set the MAKENSIS environment variable to the full path of makensis.exe.');
    process.exit(1);
  }
  log('Using NSIS compiler: ' + makensis);

  prepareStaging();
  const info = writeNsisScript(makensis);
  log('Staged application size: ' + info.sizeKb + ' KB');
  log('Compiling installer...');
  const res = spawnSync(makensis, ['/V2', '/NOCD', NSI_FILE], { cwd: BUILD_DIR, encoding: 'utf8', timeout: 600000 });
  const output = (res.stdout || '') + (res.stderr || '');
  if (res.error || res.status !== 0 || !fs.existsSync(OUT_FILE)) {
    console.error(output.slice(-4000));
    console.error('[build-installer] NSIS compilation failed (status ' + res.status + ').');
    process.exit(1);
  }
  const stat = fs.statSync(OUT_FILE);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(OUT_FILE)).digest('hex');
  log('Installer built: ' + OUT_FILE);
  log('Size: ' + (stat.size / (1024 * 1024)).toFixed(2) + ' MB');
  log('SHA-256: ' + sha256);
  if (!keepStage) {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  } else {
    log('Staging kept at ' + STAGE_DIR);
  }
}

try {
  main();
} catch (err) {
  console.error('[build-installer] ' + (err && err.stack ? err.stack : err));
  process.exit(1);
}
