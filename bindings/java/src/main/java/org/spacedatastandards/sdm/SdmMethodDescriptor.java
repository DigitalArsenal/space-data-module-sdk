package org.spacedatastandards.sdm;

public record SdmMethodDescriptor(
        String methodId,
        String inputFileId,
        String outputFileId,
        int flags
) {}
