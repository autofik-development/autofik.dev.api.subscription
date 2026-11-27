import { successResponse } from '../../../src/utils/response.util';

describe('successResponse', () => {
  it('wraps payload in the standard success envelope', () => {
    expect(
      successResponse({ id: '123' }, 'Loaded successfully', 'ITEM_LOADED'),
    ).toEqual({
      status: 'success',
      message: 'Loaded successfully',
      code: 'ITEM_LOADED',
      data: { id: '123' },
    });
  });

  it('preserves array and null payloads as-is', () => {
    expect(successResponse([], 'Empty list', 'LIST_OK').data).toEqual([]);
    expect(successResponse(null, 'Done', 'DONE_OK').data).toBeNull();
  });
});
