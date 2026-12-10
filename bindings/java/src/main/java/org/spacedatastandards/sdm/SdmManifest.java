package org.spacedatastandards.sdm;

import java.util.List;

public record SdmManifest(
        String pluginId,
        String name,
        String version,
        String runtimeBackend,
        int methodCount,
        int abiVersion,
        List<SdmMethodDescriptor> methods
) {
    public SdmManifest {
        methods = List.copyOf(methods);
    }
}
