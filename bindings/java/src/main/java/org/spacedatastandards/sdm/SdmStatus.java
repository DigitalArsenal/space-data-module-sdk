package org.spacedatastandards.sdm;

public enum SdmStatus {
    OK(0),
    INVALID_ARGUMENT(1),
    NULL_HANDLE(2),
    INVALID_FRAME(3),
    TRUNCATED_FRAME(4),
    BAD_FILE_IDENTIFIER(5),
    BAD_FLATBUFFER(6),
    METHOD_NOT_FOUND(7),
    MODULE_NOT_FOUND(8),
    INVOCATION_FAILED(9),
    CHECKSUM_MISMATCH(10),
    WASMEDGE_UNAVAILABLE(11),
    CALLBACK_FAILED(12),
    OUT_OF_MEMORY(13),
    BUFFER_TOO_SMALL(14);

    private final int code;

    SdmStatus(int code) {
        this.code = code;
    }

    public int code() {
        return code;
    }

    public static SdmStatus fromCode(int code) {
        for (SdmStatus status : values()) {
            if (status.code == code) {
                return status;
            }
        }
        throw new IllegalArgumentException("Unknown sdm_status_t code: " + code);
    }
}
