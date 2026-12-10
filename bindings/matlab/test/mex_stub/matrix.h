#ifndef SDM_TEST_MEX_STUB_MATRIX_H
#define SDM_TEST_MEX_STUB_MATRIX_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum mxClassID {
  mxUNKNOWN_CLASS = 0,
  mxCELL_CLASS,
  mxSTRUCT_CLASS,
  mxLOGICAL_CLASS,
  mxCHAR_CLASS,
  mxDOUBLE_CLASS,
  mxUINT8_CLASS,
  mxUINT32_CLASS,
  mxUINT64_CLASS,
  mxFUNCTION_CLASS
} mxClassID;

typedef enum mxComplexity {
  mxREAL = 0,
  mxCOMPLEX = 1
} mxComplexity;

typedef struct mxArray_tag mxArray;
typedef size_t mwSize;
typedef size_t mwIndex;

int mxIsChar(const mxArray* pm);
int mxIsUint8(const mxArray* pm);
int mxIsUint32(const mxArray* pm);
int mxIsUint64(const mxArray* pm);
int mxIsCell(const mxArray* pm);
int mxIsClass(const mxArray* pm, const char* class_name);

size_t mxGetNumberOfElements(const mxArray* pm);
uint8_t* mxGetUint8s(const mxArray* pm);
uint32_t* mxGetUint32s(const mxArray* pm);
uint64_t* mxGetUint64s(const mxArray* pm);

char* mxArrayToUTF8String(const mxArray* pm);
void mxFree(void* ptr);

mxArray* mxCreateString(const char* str);
mxArray* mxCreateNumericMatrix(mwSize m, mwSize n, mxClassID classid, mxComplexity flag);
mxArray* mxCreateLogicalScalar(int value);
mxArray* mxCreateCellMatrix(mwSize m, mwSize n);
void mxSetCell(mxArray* pm, mwIndex index, mxArray* value);
mxArray* mxGetCell(const mxArray* pm, mwIndex index);

mxArray* mxCreateStructMatrix(mwSize m, mwSize n, int nfields, const char** fieldnames);
void mxSetField(mxArray* pm, mwIndex index, const char* fieldname, mxArray* value);
mxArray* mxGetField(const mxArray* pm, mwIndex index, const char* fieldname);

mxArray* mxDuplicateArray(const mxArray* in);
void mxDestroyArray(mxArray* pm);

#ifdef __cplusplus
}
#endif

#endif /* SDM_TEST_MEX_STUB_MATRIX_H */
