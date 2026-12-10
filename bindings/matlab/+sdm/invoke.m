function env = invoke(hostOrMethodId, methodIdOrBytes, inputBytes)
%SDM.INVOKE Invoke an SDM native or registered two-way MATLAB/WASM method.
%
% Usage:
%   env = sdm.invoke(host, 'sds.echo', flatBufferUint8)
%   env = sdm.invoke('sds.echo', flatBufferUint8)

    if isa(hostOrMethodId, 'sdm.Host')
        if nargin < 3
            error('sdm:invoke:InvalidArgs', 'Usage: sdm.invoke(host, methodId, inputBytes)');
        end
        env = hostOrMethodId.invoke(methodIdOrBytes, inputBytes);
    else
        if nargin < 2
            error('sdm:invoke:InvalidArgs', 'Usage: sdm.invoke(methodId, inputBytes)');
        end
        host = sdm.Host();
        cleanupObj = onCleanup(@() delete(host)); %#ok<NASGU>
        env = host.invoke(hostOrMethodId, methodIdOrBytes);
    end
end
