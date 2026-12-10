#ifndef SDM_TEST_MEX_STUB_MEX_H
#define SDM_TEST_MEX_STUB_MEX_H

#include "matrix.h"

#ifdef __cplusplus
extern "C" {
#endif

void mexFunction(int nlhs, mxArray* plhs[], int nrhs, const mxArray* prhs[]);
void mexErrMsgIdAndTxt(const char* identifier, const char* fmt, ...);
int mexAtExit(void (*exit_fcn)(void));
void mexMakeArrayPersistent(mxArray* pm);
mxArray* mexCallMATLABWithTrap(
  int nlhs,
  mxArray* plhs[],
  int nrhs,
  mxArray* prhs[],
  const char* fcn_name
);

#ifdef __cplusplus
}
#endif

#endif /* SDM_TEST_MEX_STUB_MEX_H */
