package org.spacedatastandards.sdm;

public final class SdmException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final SdmStatus status;
    private final String nativeMessage;

    public SdmException(SdmStatus status, String nativeMessage) {
        super("SDM native error " + status.code() + " (" + status + "): " + nativeMessage);
        this.status = status;
        this.nativeMessage = nativeMessage;
    }

    public SdmStatus status() {
        return status;
    }

    public String nativeMessage() {
        return nativeMessage;
    }
}
