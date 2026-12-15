import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAccountSignedIn } from '../services/apiClient';
import { fetchEnquiryDesk } from '../services/enquiries/enquiryApiClient';

afterEach(() => {
  setAccountSignedIn(null);
  vi.unstubAllGlobals();
});

describe('fetchEnquiryDesk', () => {
  it('does not call the API when nobody is signed in', async () => {
    setAccountSignedIn(false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchEnquiryDesk('default')).resolves.toEqual({
      ok: false,
      status: 401,
      error: 'Sign in required',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call the API while auth is still loading and no session is saved', async () => {
    setAccountSignedIn(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchEnquiryDesk('default');
    expect(result.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
