package org.spacedatastandards.sdm;

@FunctionalInterface
public interface SdmCallback {
    byte[] invoke(String methodId, byte[] inputStreamBytes);
}
