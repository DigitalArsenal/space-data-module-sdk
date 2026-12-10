using Microsoft.Win32.SafeHandles;

namespace SpaceDataModule.Bindings;

public sealed class SdmRuntimeHandle : SafeHandleZeroOrMinusOneIsInvalid
{
    internal SdmRuntimeHandle(nint handle)
        : base(ownsHandle: true)
    {
        SetHandle(handle);
    }

    protected override bool ReleaseHandle()
    {
        SdmNativeMethods.RuntimeDestroy(handle);
        return true;
    }
}
