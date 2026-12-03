import { createContext, useContext, useEffect, useState } from 'react';
import { api, tokenStore } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(tokenStore.get()));

  useEffect(() => {
    if (!tokenStore.get()) return;
    api('/auth/me')
      .then(setUser)
      .catch(() => tokenStore.clear())
      .finally(() => setChecking(false));
  }, []);

  async function login(email, password) {
    const { token, user } = await api('/auth/login', { method: 'POST', body: { email, password } });
    tokenStore.set(token);
    setUser(user);
  }

  function logout() {
    // Recorded in the audit log; the token is read before it is cleared below.
    api('/auth/logout', { method: 'POST' }).catch(() => {});
    tokenStore.clear();
    setUser(null);
  }

  return <AuthContext.Provider value={{ user, checking, login, logout }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

/**
 * Whether the user has any of `roles`. Roles add up on the academic side: every lecturer has 'faculty',
 * plus any of 'advisor', 'coordinator' and 'dean'.
 */
export const hasRole = (user, ...roles) => (user?.roles ?? [user?.role]).some((r) => roles.includes(r));
