/**
 * Standard client-side API helper.
 * Provides timeout, credentials (cookies), and safe JSON parsing.
 */
export async function apiFetch(endpoint, options = {}) {
  const { timeout = 15000, headers = {}, ...rest } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const res = await fetch(endpoint, {
      ...rest,
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      signal: controller.signal,
    });

    clearTimeout(timer);

    let data = null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await res.json().catch(() => null);
    } else {
      const text = await res.text().catch(() => '');
      data = { error: text || `HTTP ${res.status}` };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || `Request failed with status ${res.status}`,
        data,
      };
    }

    return {
      ok: true,
      status: res.status,
      ...data,
      data: data?.data !== undefined ? data.data : data,
    };
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 408 : 0,
      error: isTimeout ? 'Request timed out. Please check your internet connection.' : (err.message || 'Network error'),
    };
  }
}

export default apiFetch;
