function mexFile = buildMex(buildDir)
%SDM.BUILDMEX Compile the two-way sdm_mex C++17 MEX gateway against libsdm_native.
%
% Usage:
%   sdm.buildMex()
%   sdm.buildMex('/path/to/cpp/build')

    thisDir = fileparts(mfilename('fullpath'));
    matlabRoot = fileparts(thisDir);
    bindingsRoot = fileparts(matlabRoot);
    includeDir = fullfile(bindingsRoot, 'cpp', 'include');
    mexSource = fullfile(matlabRoot, 'mex', 'sdm_mex.cpp');

    if nargin < 1 || isempty(buildDir)
        buildDir = fullfile(bindingsRoot, 'cpp', 'build');
    end

    flags = { ...
        '-R2018a', ...
        '-outdir', matlabRoot, ...
        ['-I' includeDir], ...
        ['-L' buildDir], ...
        '-lsdm_native' ...
    };

    if ispc
        flags{end + 1} = 'COMPFLAGS="$COMPFLAGS /std:c++17"';
    else
        flags{end + 1} = 'CXXFLAGS="$CXXFLAGS -std=c++17"';
        if ismac
            flags{end + 1} = ['LDFLAGS="$LDFLAGS -Wl,-rpath,' buildDir '"'];
        else
            flags{end + 1} = ['LDFLAGS="$LDFLAGS -Wl,-rpath,' buildDir '"'];
        end
    end

    mex(flags{:}, mexSource);
    mexFile = fullfile(matlabRoot, ['sdm_mex.' mexext]);
end
