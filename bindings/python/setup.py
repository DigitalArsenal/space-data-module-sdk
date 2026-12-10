from pathlib import Path
import os
import shutil
import sys
from setuptools import setup

try:
    from wheel.bdist_wheel import bdist_wheel as _bdist_wheel
except ImportError:  # pragma: no cover
    _bdist_wheel = None


def stage_native_library() -> None:
    lib_env = os.environ.get("SDM_NATIVE_LIB_PATH")
    if not lib_env:
        return
    src = Path(lib_env)
    if not src.is_file():
        raise FileNotFoundError(f"SDM_NATIVE_LIB_PATH does not exist: {src}")
    dst_dir = Path(__file__).parent / "src" / "space_data_module_native" / "_libs"
    dst_dir.mkdir(parents=True, exist_ok=True)
    for stale in dst_dir.iterdir():
        if stale.is_file():
            stale.unlink()
    shutil.copy2(src, dst_dir / src.name)


stage_native_library()

cmdclass = {}
if _bdist_wheel is not None:

    class PlatformWheel(_bdist_wheel):
        def finalize_options(self):
            super().finalize_options()
            self.root_is_pure = False
            plat_override = os.environ.get("SDM_WHEEL_PLAT_NAME")
            if plat_override:
                self.plat_name = plat_override
                self.plat_name_supplied = True

        def get_tag(self):
            _, _, plat = super().get_tag()
            return ("py3", "none", plat)

    cmdclass["bdist_wheel"] = PlatformWheel

setup(cmdclass=cmdclass)
