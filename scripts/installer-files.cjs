const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");

function splice(text, start, end, replacement) {
  const from = text.indexOf(start);
  const to = end ? text.indexOf(end, from + start.length) : from + start.length;
  if (from < 0 || to < 0 || text.lastIndexOf(start) !== from) {
    throw Error("Unexpected NSIS template: " + start);
  }
  return text.slice(0, from) + replacement + text.slice(to);
}

function inventory(root) {
  const files = [], directories = [];
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.name || /[$"\r\n*?:\\/]/.test(entry.name) || entry.isSymbolicLink()) {
        throw Error("Unsupported installer entry: " + entry.name);
      }
      const full = path.join(directory, entry.name);
      const relative = path.relative(root, full).replaceAll("/", "\\");
      if (entry.isDirectory()) { directories.push(relative); scan(full); }
      else if (entry.isFile()) files.push(relative);
      else throw Error("Unexpected installer file type");
    }
  }
  scan(root);
  if (!files.includes("resources\\app.asar") || !files.includes("resources\\app-update.yml")) {
    throw Error("Incomplete installer payload");
  }
  return { files, directories };
}

// Keep electron-builder's signed two-stage uninstaller and update blockmap. The
// standard install section invokes a legacy recursive uninstaller on upgrades,
// and hides NSIS file operations. Adapt only this target's compilation inputs.
module.exports = function afterPack({ appOutDir, targets }) {
  const target = targets.find(item => item.name === "nsis");
  if (!target) return;
  const compile = target.computeFinalScript;
  if (typeof compile !== "function") throw Error("Unsupported NSIS target");
  const { nsisTemplatesDir } = require("app-builder-lib/out/targets/nsis/nsisUtil");
  const template = file => read(path.join(nsisTemplatesDir, file));
  target.computeFinalScript = async function (script, isInstaller, archs) {
    if (archs.size !== 1 || ![...archs.values()].includes(appOutDir) || /[$"\r\n]/.test(appOutDir)) {
      throw Error("Expected one Windows application directory");
    }
    const { files, directories } = inventory(appOutDir);
    const uninstall = "${UNINSTALL_FILENAME}";
    const guard = ["", ...directories, ...files, uninstall]
      .map(file => '  !insertmacro CheckEntry "$INSTDIR' + (file ? "\\" + file : "") + '"');
    const remove = [...files, uninstall].map(file => '  Delete "$INSTDIR\\' + file + '"');
    for (const dir of directories.reverse()) remove.push('  RMDir "$INSTDIR\\' + dir + '"');
    const macros = read(path.join(__dirname, "installer.nsh"))
      .replace("; CHECK_ENTRIES", guard.join("\n"))
      .replace("; REMOVE_ENTRIES", remove.join("\n"));
    let install = template("installSection.nsh").replace("SetDetailsPrint none", "SetDetailsPrint both");
    install = splice(install, "!insertmacro uninstallOldVersion SHELL_CONTEXT", "SetOutPath $INSTDIR", "!insertmacro VerifyTarget\n");
    const util = template("include/installUtil.nsh");
    const helpers = ["!macro copyFile FROM TO", "Var /GLOBAL isTryToKeepShortcuts"].map(marker => {
      const from = util.indexOf(marker);
      const end = util.indexOf("!macroend", from);
      if (from < 0 || end < 0) throw Error("Missing NSIS helper: " + marker);
      return util.slice(from, end + "!macroend".length);
    }).join("\n");
    let uninstallScript = splice(template("uninstaller.nsh"), "Function un.atomicRMDir", "!ifndef UNINSTALL_SECTION_NAME", "");
    uninstallScript = splice(uninstallScript, "  # delete the installed files", "  ${ifNot} ${isKeepShortcuts}", "  !insertmacro customRemoveFiles\n");
    uninstallScript = splice(uninstallScript, "  Var /GLOBAL isDeleteAppData", "  DeleteRegKey SHELL_CONTEXT", "");
    if (/RMDir\s+\/r\b|!insertmacro\s+uninstallOldVersion|SetDetailsPrint none/i.test(install + uninstallScript + helpers + macros)) {
      throw Error("Unsafe installer template");
    }
    let source = splice(script, '!include "installUtil.nsh"', null, helpers);
    source = splice(source, '!include "installSection.nsh"', null, install);
    source = splice(source, '!include "uninstaller.nsh"', null, uninstallScript);
    // APP_BUILD_DIR selects NSIS native File /r. Its localized details list
    // shows actual extraction as each file is written instead of one 7z entry.
    source = '!define APP_BUILD_DIR "' + appOutDir + '"\n' + macros + "\n" + source;
    return compile.call(this, source, isInstaller, archs);
  };
};

module.exports.inventory = inventory;
