classdef Host < handle
    %SDM.HOST Two-way MATLAB interface to the Space Data Module native runtime.
    %
    % Supports two native backends over the same authoritative libsdm_native C ABI:
    %   1. 'mex' (default): compiled C++17 MEX gateway (sdm_mex) with full
    %      two-way MATLAB <-> native/WASM callback registration via function handles.
    %   2. 'loadlibrary': direct MATLAB loadlibrary/calllib over include/sdm_c_api.h.
    %
    % Example:
    %   host = sdm.Host();
    %   host.registerCallback('host.reverse_batch', @myReverseHandler, '*', '*');
    %   env = host.invoke('host.reverse_batch', batchBytes);

    properties (SetAccess = private)
        Backend (1, :) char = 'mex'
        Handle uint64 = uint64(0)
        LibraryAlias (1, :) char = 'sdm_native'
        LibraryPath (1, :) char = ''
        HeaderPath (1, :) char = ''
    end

    methods
        function obj = Host(varargin)
            p = inputParser();
            addParameter(p, 'Backend', 'mex', @(x) ischar(x) || isstring(x));
            addParameter(p, 'LibraryPath', getenv('SDM_NATIVE_LIB_PATH'), @(x) ischar(x) || isstring(x));
            addParameter(p, 'HeaderPath', '', @(x) ischar(x) || isstring(x));
            parse(p, varargin{:});

            obj.Backend = lower(char(p.Results.Backend));
            obj.LibraryPath = char(p.Results.LibraryPath);
            obj.HeaderPath = char(p.Results.HeaderPath);

            if strcmp(obj.Backend, 'mex')
                obj.Handle = sdm_mex('create');
            elseif strcmp(obj.Backend, 'loadlibrary')
                obj.initLoadLibrary();
            else
                error('sdm:Host:InvalidBackend', 'Unsupported backend "%s". Expected "mex" or "loadlibrary".', obj.Backend);
            end
        end

        function delete(obj)
            if strcmp(obj.Backend, 'mex')
                if obj.Handle ~= 0
                    try
                        sdm_mex('destroy', obj.Handle);
                    catch
                    end
                    obj.Handle = uint64(0);
                end
            elseif strcmp(obj.Backend, 'loadlibrary')
                if obj.Handle ~= 0 && libisloaded(obj.LibraryAlias)
                    try
                        calllib(obj.LibraryAlias, 'sdm_runtime_destroy', libpointer('sdm_runtimePtr', obj.Handle));
                    catch
                    end
                    obj.Handle = uint64(0);
                end
            end
        end

        function info = manifest(obj)
            obj.ensureOpen();
            if strcmp(obj.Backend, 'mex')
                info = sdm_mex('manifest', obj.Handle);
            else
                mPtr = libpointer('sdm_manifest_info');
                st = calllib(obj.LibraryAlias, 'sdm_get_manifest', obj.runtimePtr(), mPtr);
                obj.checkStatus(st);
                raw = mPtr.Value;
                info = struct( ...
                    'pluginId', char(raw.plugin_id), ...
                    'name', char(raw.name), ...
                    'version', char(raw.version), ...
                    'runtimeBackend', char(raw.runtime_backend), ...
                    'methodCount', uint32(raw.method_count), ...
                    'abiVersion', uint32(raw.abi_version));
            end
        end

        function hex = sha256Hex(obj, bytes)
            data = sdm.Host.asUint8Row(bytes);
            if strcmp(obj.Backend, 'mex')
                hex = sdm_mex('sha256', data);
            else
                hexBuf = blanks(65);
                [st, ~, hexOut] = calllib(obj.LibraryAlias, 'sdm_sha256_hex', data, numel(data), hexBuf);
                obj.checkStatus(st);
                hex = char(hexOut(1:64));
            end
        end

        function info = verifyFlatBuffer(obj, fbBytes, expectedFileId)
            if nargin < 3
                expectedFileId = '';
            end
            data = sdm.Host.asUint8Row(fbBytes);
            if strcmp(obj.Backend, 'mex')
                info = sdm_mex('verify_flatbuffer', data, char(expectedFileId));
            else
                infoPtr = libpointer('sdm_frame_info');
                st = calllib(obj.LibraryAlias, 'sdm_verify_flatbuffer', data, numel(data), char(expectedFileId), infoPtr);
                obj.checkStatus(st);
                info = infoPtr.Value;
            end
        end

        function framed = packFrame(obj, fbBytes)
            data = sdm.Host.asUint8Row(fbBytes);
            if strcmp(obj.Backend, 'mex')
                framed = sdm_mex('pack_frame', data);
            else
                outPtr = libpointer('uint8PtrPtr');
                outLen = libpointer('uint64Ptr', uint64(0));
                st = calllib(obj.LibraryAlias, 'sdm_frame_encode', data, numel(data), outPtr, outLen);
                obj.checkStatus(st);
                n = double(outLen.Value);
                bufPtr = outPtr.Value;
                setdatatype(bufPtr, 'uint8Ptr', 1, n);
                framed = uint8(bufPtr.Value);
                calllib(obj.LibraryAlias, 'sdm_free', bufPtr);
            end
        end

        function streamBytes = packBatch(obj, recordsCell)
            if ~iscell(recordsCell) || isempty(recordsCell)
                error('sdm:Host:InvalidArgument', 'packBatch expects a non-empty cell array of uint8 FlatBuffer payloads.');
            end
            if strcmp(obj.Backend, 'mex')
                streamBytes = sdm_mex('pack_batch', recordsCell);
            else
                parts = cell(1, numel(recordsCell));
                for k = 1:numel(recordsCell)
                    parts{k} = obj.packFrame(recordsCell{k});
                end
                streamBytes = [parts{:}];
            end
        end

        function frames = decodeStream(obj, streamBytes)
            data = sdm.Host.asUint8Row(streamBytes);
            if strcmp(obj.Backend, 'mex')
                frames = sdm_mex('decode_stream', data);
            else
                countPtr = libpointer('uint64Ptr', uint64(0));
                st = calllib(obj.LibraryAlias, 'sdm_frame_decode_stream', data, numel(data), libpointer(), uint64(0), countPtr);
                obj.checkStatus(st);
                n = double(countPtr.Value);
                infos = libpointer('sdm_frame_info', repmat(struct(), 1, n));
                st = calllib(obj.LibraryAlias, 'sdm_frame_decode_stream', data, numel(data), infos, uint64(n), countPtr);
                obj.checkStatus(st);
                frames = infos.Value;
            end
        end

        function env = verifyEnvelope(obj, envBytes)
            data = sdm.Host.asUint8Row(envBytes);
            if strcmp(obj.Backend, 'mex')
                env = sdm_mex('verify_envelope', data);
            else
                hdrPtr = libpointer('sdm_envelope_header');
                payloadPtr = libpointer('uint8PtrPtr');
                payloadLen = libpointer('uint64Ptr', uint64(0));
                st = calllib(obj.LibraryAlias, 'sdm_envelope_verify', data, numel(data), hdrPtr, payloadPtr, payloadLen);
                obj.checkStatus(st);
                env = hdrPtr.Value;
            end
        end

        function env = invoke(obj, methodId, inputBytes)
            obj.ensureOpen();
            data = sdm.Host.asUint8Row(inputBytes);
            if strcmp(obj.Backend, 'mex')
                env = sdm_mex('invoke', obj.Handle, char(methodId), data);
            else
                outPtr = libpointer('uint8PtrPtr');
                outLen = libpointer('uint64Ptr', uint64(0));
                st = calllib(obj.LibraryAlias, 'sdm_invoke', obj.runtimePtr(), char(methodId), data, numel(data), outPtr, outLen);
                obj.checkStatus(st);
                n = double(outLen.Value);
                bufPtr = outPtr.Value;
                setdatatype(bufPtr, 'uint8Ptr', 1, n);
                envBytes = uint8(bufPtr.Value);
                calllib(obj.LibraryAlias, 'sdm_free', bufPtr);
                env = struct('envelopeBytes', envBytes, 'header', obj.verifyEnvelope(envBytes));
            end
        end

        function registerCallback(obj, methodId, fnHandle, inputFileId, outputFileId)
            %REGISTERCALLBACK Register a MATLAB function handle for two-way native -> MATLAB calls.
            obj.ensureOpen();
            if ~strcmp(obj.Backend, 'mex')
                error('sdm:Host:CallbackRequiresMex', ...
                    'Two-way native -> MATLAB callbacks require the compiled MEX backend (sdm_mex).');
            end
            if ~isa(fnHandle, 'function_handle')
                error('sdm:Host:InvalidCallback', 'fnHandle must be a MATLAB function_handle.');
            end
            if nargin < 4 || isempty(inputFileId)
                inputFileId = '*';
            end
            if nargin < 5 || isempty(outputFileId)
                outputFileId = '*';
            end
            sdm_mex('register_callback', obj.Handle, char(methodId), char(inputFileId), char(outputFileId), fnHandle);
        end

        function unregisterMethod(obj, methodId)
            obj.ensureOpen();
            if strcmp(obj.Backend, 'mex')
                sdm_mex('unregister_method', obj.Handle, char(methodId));
            else
                st = calllib(obj.LibraryAlias, 'sdm_unregister_method', obj.runtimePtr(), char(methodId));
                obj.checkStatus(st);
            end
        end

        function manifestBytes = inspectWasmManifest(obj, wasmBytes)
            data = sdm.Host.asUint8Row(wasmBytes);
            if strcmp(obj.Backend, 'mex')
                manifestBytes = sdm_mex('inspect_wasm_manifest', data);
            else
                outPtr = libpointer('uint8PtrPtr');
                outLen = libpointer('uint64Ptr', uint64(0));
                st = calllib(obj.LibraryAlias, 'sdm_inspect_wasm_manifest', data, numel(data), outPtr, outLen);
                obj.checkStatus(st);
                n = double(outLen.Value);
                bufPtr = outPtr.Value;
                setdatatype(bufPtr, 'uint8Ptr', 1, n);
                manifestBytes = uint8(bufPtr.Value);
                calllib(obj.LibraryAlias, 'sdm_free', bufPtr);
            end
        end

        function loadWasmModule(obj, moduleId, wasmBytes)
            obj.ensureOpen();
            data = sdm.Host.asUint8Row(wasmBytes);
            if strcmp(obj.Backend, 'mex')
                sdm_mex('load_wasm_module', obj.Handle, char(moduleId), data);
            else
                st = calllib(obj.LibraryAlias, 'sdm_load_wasm_module', obj.runtimePtr(), char(moduleId), data, numel(data));
                obj.checkStatus(st);
            end
        end

        function tf = isWasmEdgeAvailable(obj)
            if strcmp(obj.Backend, 'mex')
                tf = logical(sdm_mex('wasmedge_available'));
            else
                tf = logical(calllib(obj.LibraryAlias, 'sdm_wasmedge_available'));
            end
        end
    end

    methods (Access = private)
        function initLoadLibrary(obj)
            if isempty(obj.HeaderPath)
                thisDir = fileparts(mfilename('fullpath'));
                obj.HeaderPath = fullfile(thisDir, '..', '..', 'cpp', 'include', 'sdm_c_api.h');
            end
            if isempty(obj.LibraryPath)
                if ismac
                    libName = 'libsdm_native.dylib';
                elseif ispc
                    libName = 'sdm_native.dll';
                else
                    libName = 'libsdm_native.so';
                end
                obj.LibraryPath = libName;
            end
            if ~libisloaded(obj.LibraryAlias)
                loadlibrary(obj.LibraryPath, obj.HeaderPath, 'alias', obj.LibraryAlias);
            end
            ptr = calllib(obj.LibraryAlias, 'sdm_runtime_create');
            if isNull(ptr)
                error('sdm:Host:CreateFailed', 'sdm_runtime_create returned NULL.');
            end
            obj.Handle = uint64(ptr.Value);
        end

        function ptr = runtimePtr(obj)
            ptr = libpointer('sdm_runtimePtr', obj.Handle);
        end

        function ensureOpen(obj)
            if obj.Handle == 0
                error('sdm:Host:Disposed', 'SDM native host handle has been destroyed.');
            end
        end

        function checkStatus(obj, st)
            if double(st) ~= 0
                msg = '';
                if libisloaded(obj.LibraryAlias)
                    msg = char(calllib(obj.LibraryAlias, 'sdm_status_string', st));
                end
                error('sdm:NativeError', 'SDM native error %d (%s)', double(st), msg);
            end
        end
    end

    methods (Static, Access = private)
        function out = asUint8Row(bytes)
            if ~isa(bytes, 'uint8')
                error('sdm:Host:InvalidBytes', 'Binary SDS payload must be a uint8 array.');
            end
            out = reshape(bytes, 1, []);
        end
    end
end
