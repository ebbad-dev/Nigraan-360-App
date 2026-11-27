import React, { useEffect, useState } from 'react';
import { apiRequest, setAuthToken } from './utils/api';
import { LandingAuthView } from './components/LandingAuthView';
import { PublicVerifyView } from './components/PublicVerifyView';
import { AdminWorkspace } from './components/AdminWorkspace';
import { ExaminerWorkspace } from './components/ExaminerWorkspace';
import { CandidateWorkspace } from './components/CandidateWorkspace';
import type { UserProfile, WorkspacePreferences } from './types';

const DEFAULT_PREFS: WorkspacePreferences = {
  font_scale: 'standard',
  surface_theme: 'warm_paper',
  navigator_position: 'right',
  line_spacing: 'comfortable',
};

export function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [preferences, setPreferences] = useState<WorkspacePreferences>(DEFAULT_PREFS);
  const [verifyMode, setVerifyMode] = useState<{ open: boolean; code: string }>({
    open: false,
    code: '',
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyCode = params.get('verify');
    if (verifyCode) {
      setVerifyMode({ open: true, code: verifyCode });
    }

    // Restore authenticated session seamlessly via server HttpOnly session cookie (supports exam refresh recovery!)
    apiRequest<{ authenticated: boolean; user: UserProfile | null; preferences?: WorkspacePreferences }>('/api/auth/session')
      .then((res) => {
        if (res.authenticated && res.user) {
          setUser(res.user);
          if (res.preferences) setPreferences(res.preferences);
        } else {
          setUser(null);
        }
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setBootstrapping(false);
      });
  }, []);

  const handleLoginSuccess = async (token: string, loggedInUser: UserProfile) => {
    setAuthToken(token);
    setUser(loggedInUser);
    setVerifyMode({ open: false, code: '' });
    try {
      const me = await apiRequest<{ preferences: WorkspacePreferences }>('/api/auth/me');
      if (me.preferences) setPreferences(me.preferences);
    } catch {
      // use defaults
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network error on logout
    }
    setAuthToken(null);
    setUser(null);
    window.sessionStorage.removeItem('nigran360_active_attempt_id');
  };

  if (bootstrapping) {
    return (
      <div className="min-h-screen bg-[#F6F5F2] flex items-center justify-center">
        <p className="font-display text-base font-semibold text-[#525B65]">Loading نگران 360...</p>
      </div>
    );
  }

  if (verifyMode.open) {
    return (
      <PublicVerifyView
        initialCode={verifyMode.code}
        onBack={() => {
          setVerifyMode({ open: false, code: '' });
          if (window.location.search.includes('verify=')) {
            window.history.replaceState({}, '', '/');
          }
        }}
      />
    );
  }

  if (!user) {
    return (
      <LandingAuthView
        onLoginSuccess={handleLoginSuccess}
        onOpenVerify={() => setVerifyMode({ open: true, code: '' })}
      />
    );
  }

  if (user.role === 'administrator') {
    return (
      <AdminWorkspace
        user={user}
        onLogout={handleLogout}
        onOpenVerify={() => setVerifyMode({ open: true, code: '' })}
      />
    );
  }

  if (user.role === 'examiner') {
    return (
      <ExaminerWorkspace
        user={user}
        onLogout={handleLogout}
        onOpenVerify={(code) => setVerifyMode({ open: true, code: code || '' })}
      />
    );
  }

  return (
    <CandidateWorkspace
      user={user}
      preferences={preferences}
      onPreferencesChange={setPreferences}
      onLogout={handleLogout}
      onOpenVerify={(code) => setVerifyMode({ open: true, code: code || '' })}
    />
  );
}

export default App;
