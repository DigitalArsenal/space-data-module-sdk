package org.spacedatastandards.sdm;

import java.util.Arrays;

public record SdmFrameInfo(
        int frameOffset,
        int payloadOffset,
        int payloadLength,
        int rootTableOffset,
        String fileIdentifier,
        byte[] sha256,
        String sha256Hex
) {
    public SdmFrameInfo {
        sha256 = Arrays.copyOf(sha256, sha256.length);
    }

    @Override
    public byte[] sha256() {
        return Arrays.copyOf(sha256, sha256.length);
    }
}
