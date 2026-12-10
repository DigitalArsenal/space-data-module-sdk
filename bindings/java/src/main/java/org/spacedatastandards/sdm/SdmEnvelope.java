package org.spacedatastandards.sdm;

import java.util.Arrays;
import java.util.List;

public record SdmEnvelope(
        int version,
        int flags,
        SdmStatus status,
        int recordCount,
        String primaryFileId,
        int payloadLength,
        byte[] payloadSha256,
        String payloadSha256Hex,
        byte[] envelopeBytes,
        byte[] payloadBytes,
        List<SdmFrameInfo> frames
) {
    public SdmEnvelope {
        payloadSha256 = Arrays.copyOf(payloadSha256, payloadSha256.length);
        envelopeBytes = Arrays.copyOf(envelopeBytes, envelopeBytes.length);
        payloadBytes = Arrays.copyOf(payloadBytes, payloadBytes.length);
        frames = List.copyOf(frames);
    }

    public byte[] framePayload(int index) {
        SdmFrameInfo f = frames.get(index);
        return Arrays.copyOfRange(payloadBytes, f.payloadOffset(), f.payloadOffset() + f.payloadLength());
    }
}
