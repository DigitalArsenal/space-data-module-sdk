function [host, manifestInfo, wasmManifestBytes] = loadModule(moduleId, wasmPathOrBytes, varargin)
%SDM.LOADMODULE Load and inspect an SDN WASM module into an sdm.Host runtime.
%
% Usage:
%   [host, manifestInfo, wasmManifestBytes] = sdm.loadModule('my.module', 'dist/isomorphic/module.wasm')
%   [host, manifestInfo, wasmManifestBytes] = sdm.loadModule('my.module', wasmUint8Bytes, 'InspectOnly', true)

    p = inputParser();
    addParameter(p, 'Backend', 'mex', @(x) ischar(x) || isstring(x));
    addParameter(p, 'InspectOnly', false, @islogical);
    parse(p, varargin{:});

    if ischar(wasmPathOrBytes) || isstring(wasmPathOrBytes)
        fid = fopen(char(wasmPathOrBytes), 'rb');
        if fid < 0
            error('sdm:loadModule:FileNotFound', 'Cannot open WASM file: %s', char(wasmPathOrBytes));
        end
        cleaner = onCleanup(@() fclose(fid)); %#ok<NASGU>
        wasmBytes = fread(fid, inf, '*uint8')';
    elseif isa(wasmPathOrBytes, 'uint8')
        wasmBytes = reshape(wasmPathOrBytes, 1, []);
    else
        error('sdm:loadModule:InvalidInput', 'Expected a file path or uint8 array for wasmPathOrBytes.');
    end

    host = sdm.Host('Backend', p.Results.Backend);
    wasmManifestBytes = host.inspectWasmManifest(wasmBytes);
    if ~p.Results.InspectOnly
        host.loadWasmModule(char(moduleId), wasmBytes);
    end
    manifestInfo = host.manifest();
end
