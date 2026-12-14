import axios from 'axios';

// The admin password is checked on the server against CRM_ADMIN_PASSWORD.
// After login it's kept in sessionStorage (cleared when the tab closes) and
// sent as x-admin-password on every axios request.
const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;
const KEY = 'enigma_admin_pw';

const apply = (password: string | null) => {
  if (password) axios.defaults.headers.common['x-admin-password'] = password;
  else delete axios.defaults.headers.common['x-admin-password'];
};

export async function adminLogin(password: string): Promise<boolean> {
  try {
    await axios.post(`${API_BASE_URL}/admin/login`, {}, { headers: { 'x-admin-password': password } });
    sessionStorage.setItem(KEY, password);
    apply(password);
    return true;
  } catch {
    return false;
  }
}

// Returns true if a saved session is still valid.
export async function restoreAdminSession(): Promise<boolean> {
  const saved = sessionStorage.getItem(KEY);
  if (!saved) return false;
  const ok = await adminLogin(saved);
  if (!ok) adminLogout();
  return ok;
}

export function adminLogout() {
  sessionStorage.removeItem(KEY);
  apply(null);
}
