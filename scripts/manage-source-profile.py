"""Source-checkout install/uninstall only. No dependencies beyond Python 3."""
import json
import os
import signal
import stat
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

PLUGIN = "dsh-super-kanban"


@contextmanager
def finish_local_transaction():
    # The transaction is only a few local writes. Deliver ordinary termination
    # after cleanup, not between the module-link and manifest replacements.
    # A hard kill remains recoverable by DSH's dead-PID lock handling.
    if not hasattr(signal, "pthread_sigmask"):
        yield
        return
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


@contextmanager
def profile_writer(manifest):
    # DSH's withFileLock uses the lexical path, even if package.json is a symlink.
    # Its contenders recognise a live process by the exact decimal-PID/newline record.
    lock = manifest.with_name(manifest.name + ".lock")
    try:
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except (FileExistsError, PermissionError) as exc:
        if isinstance(exc, FileExistsError) or os.path.lexists(lock):
            raise SystemExit("ERROR: DSH profile is busy (package.json.lock). "
                             "Wait for the other plugin operation to finish, then retry. No changes made.")
        raise
    owned = os.fstat(fd)
    try:
        with os.fdopen(fd, "w", encoding="ascii", newline="\n") as stream:
            stream.write(str(os.getpid()) + "\n")
        yield
    finally:
        # Never steal an existing/stale lock or remove a replacement owned by
        # another writer. Let DSH handle abandoned-lock recovery.
        try:
            if os.path.samestat(lock.lstat(), owned):
                lock.unlink()
        except FileNotFoundError:
            pass


def stage_manifest(tempdir, manifest, data):
    staged = Path(tempdir) / "package.json"
    staged.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    staged.chmod(stat.S_IMODE(manifest.stat().st_mode))
    return staged


def confirm_source(profile, data, module, checkout, action):
    # A symlink is not proof of a source install: pnpm's registry installs can
    # use symlinks too. Resolve the manifest spec relative to the *profile*,
    # not a symlinked package.json's target directory (DSH's dependencySpec).
    deps = data.get("dependencies", {})
    if not isinstance(deps, dict):
        raise ValueError("profile dependencies must be an object")
    expected = checkout.resolve()
    declared = PLUGIN in deps
    spec = deps.get(PLUGIN)
    matched = False
    if isinstance(spec, str) and spec.startswith("link:") and spec[5:]:
        local = spec[5:]
        if local == "~" or local.startswith("~/"):
            local = str(Path.home()) + local[1:]
        matched = Path(os.path.abspath(profile / local)).resolve() == expected
    link = module.is_symlink()
    if (declared and not matched) or (link and module.resolve() != expected and not (
            action == "install" and matched and not module.exists())):
        raise SystemExit("ERROR: this profile records or links a different installation. "
                         "Use its owning checkout or uninstall it from DSH before switching. No changes made.")
    return declared or link


def inspect_profile(profile, checkout):
    """Read the on-disk source registration without acquiring a writer lock."""
    manifest = profile / "package.json"
    lock = profile / "package.json.lock"
    module = profile / "node_modules" / PLUGIN
    if os.path.lexists(lock):
        raise SystemExit("ERROR: DSH profile is busy. Retry the read-only check when its operation finishes.")
    if not manifest.is_file():
        raise SystemExit("ERROR: profile manifest not found; no source installation verified.")
    before = manifest.stat()
    data = json.loads(manifest.read_text(encoding="utf-8"))
    confirm_source(profile, data, module, checkout, "check")
    if PLUGIN not in data.get("dependencies", {}):
        raise SystemExit("ERROR: this checkout is not declared as a source dependency in the profile.")
    if not module.is_symlink() or not module.exists():
        raise SystemExit("ERROR: the source module link is missing or is not a link to this checkout.")
    bundles = data.get("dsh", {}).get("profile", {}).get("bundles", [])
    if not isinstance(bundles, list) or PLUGIN not in bundles:
        raise SystemExit("ERROR: source module found, but its profile bundle is not enabled.")
    after = manifest.stat()
    if (os.path.lexists(lock) or not os.path.samestat(before, after)
            or (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size)):
        raise SystemExit("ERROR: DSH profile changed during inspection; retry the read-only check.")
    version = json.loads((checkout / "package.json").read_text(encoding="utf-8")).get("version")
    if not isinstance(version, str) or not version:
        raise ValueError("checkout package version is missing")
    print(f"  profile : this source checkout ({version}) is linked and enabled on disk")


def install(profile, manifest, module, plugin_dir):
    # Keep the first-install snapshot byte-for-byte, including CRLF endings.
    original = manifest.read_bytes()
    data = json.loads(original.decode("utf-8"))
    confirm_source(profile, data, module, plugin_dir, "install")
    deps = data.setdefault("dependencies", {})
    bundles = data.setdefault("dsh", {}).setdefault("profile", {}).setdefault("bundles", [])
    if not isinstance(bundles, list):
        raise ValueError("profile bundles must be a list")
    # confirm_source proved any existing declaration is this checkout. A
    # re-install must not rewrite two files DSH observes (or capture a bogus
    # "before install" snapshot just because a valid link had no backup).
    manifest_ready = PLUGIN in deps and PLUGIN in bundles
    link_ready = module.is_symlink() and module.resolve() == plugin_dir.resolve()
    if manifest_ready and link_ready:
        print("  profile : already linked and enabled; no profile changes or reload needed")
        return
    if PLUGIN not in deps:
        deps[PLUGIN] = f"link:{plugin_dir}"
    if PLUGIN not in bundles:
        bundles.append(PLUGIN)

    with tempfile.TemporaryDirectory(dir=manifest.parent) as temp:
        staged_manifest = None if manifest_ready else stage_manifest(temp, manifest, data)
        module.parent.mkdir(exist_ok=True)
        previous_link = os.readlink(module) if module.is_symlink() else None
        backup = profile / "super-kanban-profile-backup.json"
        with tempfile.TemporaryDirectory(dir=profile) as backup_temp:
            staged_backup = Path(backup_temp) / "backup.json"
            staged_backup.write_bytes(original)
            staged_backup.chmod(0o600)
            try:
                os.link(staged_backup, backup)
                print(f"  backup  : {backup} (first-install snapshot; not auto-restored)")
            except FileExistsError:
                pass
        if link_ready:
            os.replace(staged_manifest, manifest)
        else:
            with tempfile.TemporaryDirectory(dir=module.parent) as module_temp:
                staged_link = Path(module_temp) / "plugin"
                staged_link.symlink_to(plugin_dir, target_is_directory=True)
                os.replace(staged_link, module)
                if staged_manifest is not None:
                    try:
                        os.replace(staged_manifest, manifest)
                    except OSError:
                        if previous_link is None:
                            module.unlink()
                        else:
                            staged_link.symlink_to(previous_link, target_is_directory=True)
                            os.replace(staged_link, module)
                        raise
    print("  profile : dependency + bundle selection written")
    print('Installed. Reload the DSH window or restart DSH to open "任务看板" from the sidebar.')


def uninstall(profile_dir, manifest, module, plugin_dir):
    previous_link = os.readlink(module) if module.is_symlink() else None
    if not manifest.exists():
        confirm_source(profile_dir, {}, module, plugin_dir, "uninstall")
        if previous_link is not None:
            module.unlink()
        print("  profile : manifest not found, skipping profile edit")
        return
    data = json.loads(manifest.read_text(encoding="utf-8"))
    owned = confirm_source(profile_dir, data, module, plugin_dir, "uninstall")
    deps = data.get("dependencies")
    if isinstance(deps, dict):
        deps.pop(PLUGIN, None)
    dsh = data.get("dsh")
    profile = dsh.get("profile") if isinstance(dsh, dict) else None
    bundles = profile.get("bundles") if isinstance(profile, dict) else None
    if not owned:
        if isinstance(bundles, list) and PLUGIN in bundles:
            raise SystemExit("ERROR: orphan bundle entry; unable to verify the owning checkout. "
                             "Use the DSH plugin page to remove it. No changes made.")
        print("  profile : source plugin not installed; nothing to remove")
        return
    if isinstance(bundles, list):
        bundles[:] = [entry for entry in bundles if entry != PLUGIN]

    with tempfile.TemporaryDirectory(dir=manifest.parent) as temp:
        staged_manifest = stage_manifest(temp, manifest, data)
        if previous_link is not None:
            module.unlink()
        try:
            os.replace(staged_manifest, manifest)
        except OSError:
            if previous_link is not None:
                module.symlink_to(previous_link, target_is_directory=True)
            raise
    print("  profile : dependency + bundle selection removed")


def manage(action, profile, plugin_dir):
    if action == "check":
        return inspect_profile(profile, plugin_dir)
    if action not in {"install", "uninstall"}:
        raise ValueError("invalid source profile operation")
    manifest = profile / "package.json"
    module = profile / "node_modules" / PLUGIN
    if action == "uninstall" and not profile.exists():
        print("  profile : not found, nothing to remove")
        return
    # Do not split preflight, backup, manifest, module-link and rollback across
    # different holders. A shell-level existence check alone would race DSH.
    with finish_local_transaction(), profile_writer(manifest):
        if module.exists() and not module.is_symlink():
            raise SystemExit("ERROR: a package directory already exists; uninstall it from the DSH plugin page.")
        if action == "install":
            if not manifest.is_file():
                raise SystemExit("ERROR: profile manifest not found. Open DSH once to initialize the profile.")
            install(profile, manifest.resolve(strict=True), module, plugin_dir)
        else:
            uninstall(profile, manifest.resolve(), module, plugin_dir)


if __name__ == "__main__":
    try:
        manage(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
    except (OSError, ValueError, TypeError, AttributeError, RuntimeError) as error:
        sys.exit(f"ERROR: source profile operation failed: {error}")
