import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Users,
  Shield,
  FileText,
  Settings,
  ClipboardList,
  LogOut,
  Plus,
  CheckCircle2,
  XCircle,
  Search,
  RefreshCw,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { apiRequest, ApiError } from '../utils/api';
import type { UserProfile, UserRole } from '../types';

interface AdminWorkspaceProps {
  user: UserProfile;
  onLogout: () => void;
  onOpenVerify: () => void;
}

type AdminTab = 'overview' | 'users' | 'permissions' | 'examinations' | 'audit' | 'settings';

const PERMISSION_MATRIX = [
  { capability: 'Manage user accounts & assign roles', admin: 'Full', examiner: 'None', candidate: 'None' },
  { capability: 'Configure platform policies & settings', admin: 'Full', examiner: 'None', candidate: 'None' },
  { capability: 'Author question bank & examinations', admin: 'Full', examiner: 'Own Exams', candidate: 'None' },
  { capability: 'Preview exams in isolated sandbox', admin: 'Full', examiner: 'Own Exams', candidate: 'None' },
  { capability: 'Monitor active attempts & post announcements', admin: 'Full', examiner: 'Own Exams', candidate: 'Read Announcements' },
  { capability: 'Grade written responses & publish results', admin: 'Full', examiner: 'Own Exams', candidate: 'None' },
  { capability: 'Take enrolled exams & sync answers', admin: 'None', examiner: 'Sandbox Only', candidate: 'Eligible Only' },
  { capability: 'Download own published result PDF & QR', admin: 'All', examiner: 'Own Exams', candidate: 'Own Published Only' },
];

export const AdminWorkspace: React.FC<AdminWorkspaceProps> = ({ user, onLogout, onOpenVerify }) => {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [overview, setOverview] = useState<any>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');

  // Create user modal form
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('candidate');
  const [newPassword, setNewPassword] = useState('');
  const [newDept, setNewDept] = useState('Computer Science');
  const [newRoll, setNewRoll] = useState('');
  const [savingUser, setSavingUser] = useState(false);

  // Settings form
  const [settingsMap, setSettingsMap] = useState<Record<string, string>>({});
  const [savingSettings, setSavingSettings] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, usr] = await Promise.all([
        apiRequest('/api/admin/overview'),
        apiRequest<{ users: UserProfile[] }>('/api/admin/users'),
      ]);
      setOverview(ov);
      setUsers(usr.users);
      const map: Record<string, string> = {};
      for (const s of ov.settings ?? []) {
        map[s.key] = s.value;
      }
      setSettingsMap(map);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load administrator data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingUser(true);
    setError(null);
    try {
      await apiRequest('/api/admin/users', {
        method: 'POST',
        body: {
          email: newEmail,
          full_name: newName,
          role: newRole,
          password: newPassword,
          department: newDept,
          roll_number: newRole === 'candidate' ? newRoll || null : null,
        },
      });
      setShowCreateUser(false);
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewRoll('');
      setNotice('Account created and persisted cleanly.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create user.');
    } finally {
      setSavingUser(false);
    }
  };

  const handleToggleUserStatus = async (target: UserProfile) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, {
        method: 'PATCH',
        body: { is_active: !target.is_active },
      });
      setNotice(`Updated account status for ${target.full_name}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user.');
    }
  };

  const handleRoleChange = async (target: UserProfile, nextRole: UserRole) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, {
        method: 'PATCH',
        body: { role: nextRole },
      });
      setNotice(`Assigned role '${nextRole}' to ${target.full_name}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change role.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: settingsMap,
      });
      setNotice('Platform settings saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const filteredUsers = users.filter((u) => {
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    const q = userSearch.trim().toLowerCase();
    const matchesQuery =
      !q ||
      u.full_name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.roll_number ?? '').toLowerCase().includes(q);
    return matchesRole && matchesQuery;
  });

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Platform Overview', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'users', label: 'User Accounts', icon: <Users className="w-4 h-4" /> },
    { id: 'permissions', label: 'Role Permissions', icon: <Shield className="w-4 h-4" /> },
    { id: 'examinations', label: 'Examinations', icon: <FileText className="w-4 h-4" /> },
    { id: 'audit', label: 'Audit Trail', icon: <RefreshCw className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#F6F5F2] text-[#161B22] flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-[#E2DFD8] flex flex-col shrink-0">
        <div className="px-6 py-5 border-b border-[#EAE7E0] flex items-center justify-between">
          <BrandMark size="sm" />
        </div>
        <div className="px-5 py-4 border-b border-[#EAE7E0]">
          <p className="text-xs font-medium text-[#0D7377]">Administrator Console</p>
          <p className="text-sm font-semibold text-[#161B22] mt-0.5 truncate">{user.full_name}</p>
          <p className="text-xs text-[#646D78] truncate">{user.email}</p>
        </div>

        <nav aria-label="Administrator sections" className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.id
                  ? 'bg-[#E6F3F3] text-[#0A5B5E]'
                  : 'text-[#434B54] hover:bg-[#F6F5F2] hover:text-[#161B22]'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>

        <div className="mt-auto p-4 border-t border-[#EAE7E0] hidden lg:flex flex-col gap-2">
          <button
            type="button"
            onClick={onOpenVerify}
            className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#434B54] hover:text-[#0D7377] transition-colors cursor-pointer"
          >
            Public Verification Portal
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-[#525B65] hover:text-[#B91C1C] rounded-lg hover:bg-[#FDF2F2] transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-[#E2DFD8] px-6 lg:px-10 py-4 flex items-center justify-between gap-4">
          <div className="text-sm text-[#646D78]">
            <span>Governance</span>
            <span className="mx-2">/</span>
            <span className="font-semibold text-[#161B22]">
              {navItems.find((n) => n.id === tab)?.label}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {tab === 'users' && (
              <button
                type="button"
                onClick={() => setShowCreateUser(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add User
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#434B54] border border-[#E2DFD8] rounded-lg"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </header>

        <main className="p-6 lg:p-10 max-w-6xl w-full mx-auto space-y-8">
          {error && (
            <div role="alert" className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F5C2C2] text-sm text-[#991B1B]">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-4 rounded-xl bg-[#EEF9F1] border border-[#BFE7CA] text-sm text-[#15803D] flex items-center justify-between">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-xs underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-5">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-28 bg-white border border-[#E2DFD8] rounded-xl animate-pulse" />
              ))}
            </div>
          ) : (
            <>
              {/* OVERVIEW */}
              {tab === 'overview' && overview && (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-8">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Platform Overview</h1>
                    <p className="text-base text-[#525B65] mt-1">
                      Live governance summary across institutional accounts, active examinations, and verified reports.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
                    {[
                      { label: 'Total Accounts', value: overview.counts.total_users, meta: `${overview.counts.examiners} examiners · ${overview.counts.candidates} candidates` },
                      { label: 'Examinations', value: overview.counts.total_exams, meta: `${overview.counts.ongoing_exams} currently ongoing` },
                      { label: 'Active Attempts', value: overview.counts.active_attempts, meta: `${overview.counts.submitted_attempts} finalized` },
                      { label: 'Verified Reports', value: overview.counts.verified_reports, meta: `${overview.counts.total_questions} bank questions` },
                    ].map((stat) => (
                      <div key={stat.label} className="bg-white border border-[#E2DFD8] rounded-xl p-5">
                        <p className="text-xs font-medium text-[#646D78]">{stat.label}</p>
                        <p className="font-mono-num text-3xl font-bold text-[#161B22] mt-2">{stat.value}</p>
                        <p className="text-xs text-[#525B65] mt-2">{stat.meta}</p>
                      </div>
                    ))}
                  </div>

                  <section className="bg-white border border-[#E2DFD8] rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-[#EAE7E0] flex items-center justify-between">
                      <h2 className="font-display text-lg font-bold text-[#161B22]">Recent Governance Activity</h2>
                      <button
                        type="button"
                        onClick={() => setTab('audit')}
                        className="text-sm font-medium text-[#0D7377] hover:underline cursor-pointer"
                      >
                        Full Audit Log
                      </button>
                    </div>
                    <div className="divide-y divide-[#EAE7E0]">
                      {(overview.recent_audit ?? []).slice(0, 6).map((log: any) => (
                        <div key={log.id} className="px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                          <div>
                            <span className="font-semibold text-[#161B22]">{log.action.replace(/_/g, ' ')}</span>
                            <span className="text-[#646D78]"> · {log.actor_name ?? 'System'} ({log.actor_role ?? 'system'})</span>
                          </div>
                          <span className="font-mono-num text-xs text-[#646D78]">
                            {new Date(log.created_at).toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                </motion.div>
              )}

              {/* USERS MANAGEMENT */}
              {tab === 'users' && (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                      <h1 className="font-display text-3xl font-bold text-[#161B22]">User &amp; Role Management</h1>
                      <p className="text-sm text-[#525B65] mt-1">
                        Provision institutional accounts, assign roles, and revoke access immediately.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative">
                        <Search className="w-4 h-4 text-[#646D78] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="search"
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder="Search name, email, roll..."
                          aria-label="Search users"
                          className="pl-9 pr-3.5 py-2 text-sm bg-white border border-[#D8D4CB] rounded-lg"
                        />
                      </div>
                      <div className="flex items-center gap-1 p-1 bg-[#EAE7E0] rounded-lg">
                        {['all', 'administrator', 'examiner', 'candidate'].map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => setRoleFilter(r)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                              roleFilter === r ? 'bg-white text-[#161B22] shadow-xs' : 'text-[#525B65] hover:text-[#161B22]'
                            }`}
                          >
                            {r}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#EAE7E0] text-xs font-semibold text-[#646D78] bg-[#FAF9F6]">
                          <th className="py-3.5 px-5">User</th>
                          <th className="py-3.5 px-4">Department / Roll</th>
                          <th className="py-3.5 px-4">Role Assignment</th>
                          <th className="py-3.5 px-4">Status</th>
                          <th className="py-3.5 px-5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0] text-sm">
                        {filteredUsers.map((u) => (
                          <tr key={u.id} className="hover:bg-[#FAF9F6]">
                            <td className="py-3.5 px-5">
                              <div className="font-semibold text-[#161B22]">{u.full_name}</div>
                              <div className="text-xs text-[#646D78]">{u.email}</div>
                            </td>
                            <td className="py-3.5 px-4 text-[#434B54]">
                              <div>{u.department || '—'}</div>
                              {u.roll_number && <div className="font-mono-num text-xs text-[#646D78]">{u.roll_number}</div>}
                            </td>
                            <td className="py-3.5 px-4">
                              <select
                                aria-label={`Change role for ${u.full_name}`}
                                value={u.role}
                                disabled={u.id === user.id}
                                onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                                className="px-2.5 py-1.5 text-xs font-medium bg-[#F6F5F2] border border-[#D8D4CB] rounded-md capitalize"
                              >
                                <option value="administrator">Administrator</option>
                                <option value="examiner">Examiner</option>
                                <option value="candidate">Candidate</option>
                              </select>
                            </td>
                            <td className="py-3.5 px-4">
                              <span
                                className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                                  u.is_active ? 'text-[#15803D]' : 'text-[#B91C1C]'
                                }`}
                              >
                                {u.is_active ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                                {u.is_active ? 'Active' : 'Suspended'}
                              </span>
                            </td>
                            <td className="py-3.5 px-5 text-right">
                              <button
                                type="button"
                                disabled={u.id === user.id}
                                onClick={() => handleToggleUserStatus(u)}
                                className="text-xs font-semibold text-[#0D7377] hover:underline disabled:opacity-40 cursor-pointer"
                              >
                                {u.is_active ? 'Deactivate' : 'Reactivate'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* PERMISSIONS MATRIX */}
              {tab === 'permissions' && (
                <div className="space-y-6">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Role-Based Access Control Matrix</h1>
                    <p className="text-sm text-[#525B65] mt-1">
                      Every boundary below is enforced server-side on API routes—never solely in client navigation.
                    </p>
                  </div>
                  <div className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[#EAE7E0] text-xs font-semibold text-[#646D78] bg-[#FAF9F6]">
                          <th className="py-3.5 px-5">System Capability</th>
                          <th className="py-3.5 px-4">Administrator</th>
                          <th className="py-3.5 px-4">Examiner</th>
                          <th className="py-3.5 px-4">Candidate</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {PERMISSION_MATRIX.map((row) => (
                          <tr key={row.capability}>
                            <td className="py-3.5 px-5 font-medium text-[#161B22]">{row.capability}</td>
                            <td className="py-3.5 px-4 text-[#0D7377] font-semibold">{row.admin}</td>
                            <td className="py-3.5 px-4 text-[#434B54]">{row.examiner}</td>
                            <td className="py-3.5 px-4 text-[#434B54]">{row.candidate}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* EXAMINATIONS OVERVIEW */}
              {tab === 'examinations' && overview && (
                <div className="space-y-6">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Platform Examinations</h1>
                    <p className="text-sm text-[#525B65] mt-1">Cross-faculty visibility into examination schedules and submission status.</p>
                  </div>
                  <div className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[#EAE7E0] text-xs font-semibold text-[#646D78] bg-[#FAF9F6]">
                          <th className="py-3.5 px-5">Examination</th>
                          <th className="py-3.5 px-4">Examiner</th>
                          <th className="py-3.5 px-4">Lifecycle</th>
                          <th className="py-3.5 px-4 text-right">Enrolled</th>
                          <th className="py-3.5 px-5 text-right">Attempts</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {(overview.examinations ?? []).map((ex: any) => (
                          <tr key={ex.id}>
                            <td className="py-3.5 px-5">
                              <div className="font-semibold text-[#161B22]">{ex.title}</div>
                              <div className="text-xs font-mono-num text-[#646D78]">{ex.code} · {ex.duration_minutes} min</div>
                            </td>
                            <td className="py-3.5 px-4 text-[#434B54]">{ex.examiner_name}</td>
                            <td className="py-3.5 px-4 capitalize font-medium text-[#0D7377]">{ex.status}</td>
                            <td className="py-3.5 px-4 text-right font-mono-num">{ex.enrolled_count}</td>
                            <td className="py-3.5 px-5 text-right font-mono-num">{ex.attempt_count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* AUDIT LOGS */}
              {tab === 'audit' && overview && (
                <div className="space-y-6">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Immutable Audit Trail</h1>
                    <p className="text-sm text-[#525B65] mt-1">Chronological record of authentication, lifecycle transitions, imports, and publications.</p>
                  </div>
                  <div className="bg-white border border-[#E2DFD8] rounded-xl overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[#EAE7E0] text-xs font-semibold text-[#646D78] bg-[#FAF9F6]">
                          <th className="py-3.5 px-5">Timestamp</th>
                          <th className="py-3.5 px-4">Action</th>
                          <th className="py-3.5 px-4">Actor</th>
                          <th className="py-3.5 px-5">Entity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE7E0]">
                        {(overview.recent_audit ?? []).map((log: any) => (
                          <tr key={log.id}>
                            <td className="py-3 px-5 font-mono-num text-xs text-[#646D78] whitespace-nowrap">
                              {new Date(log.created_at).toLocaleString()}
                            </td>
                            <td className="py-3 px-4 font-semibold text-[#161B22]">{log.action}</td>
                            <td className="py-3 px-4 text-[#434B54]">
                              {log.actor_name ?? 'System'} · <span className="capitalize">{log.actor_role ?? 'system'}</span>
                            </td>
                            <td className="py-3 px-5 font-mono-num text-xs text-[#646D78]">
                              {log.entity_type} {log.entity_id ? `(${log.entity_id.slice(0, 10)})` : ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SETTINGS */}
              {tab === 'settings' && (
                <div className="space-y-6 max-w-2xl">
                  <div>
                    <h1 className="font-display text-3xl font-bold text-[#161B22]">Institutional Settings</h1>
                    <p className="text-sm text-[#525B65] mt-1">Configure organization identity, sync intervals, and monitoring policy notices.</p>
                  </div>
                  <form onSubmit={handleSaveSettings} className="bg-white border border-[#E2DFD8] rounded-xl p-6 space-y-5">
                    <div>
                      <label htmlFor="set-inst" className="block text-sm font-medium text-[#161B22] mb-1.5">
                        Institution Name (displayed on official PDF reports)
                      </label>
                      <input
                        id="set-inst"
                        type="text"
                        value={settingsMap.institution_name ?? ''}
                        onChange={(e) => setSettingsMap({ ...settingsMap, institution_name: e.target.value })}
                        className="w-full px-4 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="set-autosave" className="block text-sm font-medium text-[#161B22] mb-1.5">
                          Autosave Interval (ms)
                        </label>
                        <input
                          id="set-autosave"
                          type="number"
                          value={settingsMap.autosave_interval_ms ?? '4000'}
                          onChange={(e) => setSettingsMap({ ...settingsMap, autosave_interval_ms: e.target.value })}
                          className="w-full px-4 py-2.5 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        />
                      </div>
                      <div>
                        <label htmlFor="set-hb" className="block text-sm font-medium text-[#161B22] mb-1.5">
                          Heartbeat Sync Interval (ms)
                        </label>
                        <input
                          id="set-hb"
                          type="number"
                          value={settingsMap.heartbeat_interval_ms ?? '15000'}
                          onChange={(e) => setSettingsMap({ ...settingsMap, heartbeat_interval_ms: e.target.value })}
                          className="w-full px-4 py-2.5 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="set-notice" className="block text-sm font-medium text-[#161B22] mb-1.5">
                        Neutral Monitoring Interpretation Policy Notice
                      </label>
                      <textarea
                        id="set-notice"
                        rows={3}
                        value={settingsMap.monitoring_policy_notice ?? ''}
                        onChange={(e) => setSettingsMap({ ...settingsMap, monitoring_policy_notice: e.target.value })}
                        className="w-full px-4 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingSettings}
                      className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg transition-colors cursor-pointer"
                    >
                      {savingSettings ? 'Saving...' : 'Save Settings'}
                    </button>
                  </form>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Create User Modal */}
      {showCreateUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
          className="fixed inset-0 z-50 bg-[#161B22]/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white border border-[#E2DFD8] rounded-2xl max-w-lg w-full p-7">
            <h2 id="create-user-title" className="font-display text-xl font-bold text-[#161B22] mb-4">
              Provision New Institutional Account
            </h2>
            <form onSubmit={handleCreateUser} className="space-y-4">
              <div>
                <label htmlFor="new-name" className="block text-sm font-medium mb-1">Full Name</label>
                <input
                  id="new-name"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="new-email" className="block text-sm font-medium mb-1">Email</label>
                  <input
                    id="new-email"
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="new-role" className="block text-sm font-medium mb-1">Role</label>
                  <select
                    id="new-role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  >
                    <option value="candidate">Candidate</option>
                    <option value="examiner">Examiner</option>
                    <option value="administrator">Administrator</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="new-dept" className="block text-sm font-medium mb-1">Department</label>
                  <input
                    id="new-dept"
                    value={newDept}
                    onChange={(e) => setNewDept(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                  />
                </div>
                {newRole === 'candidate' && (
                  <div>
                    <label htmlFor="new-roll" className="block text-sm font-medium mb-1">Roll Number</label>
                    <input
                      id="new-roll"
                      value={newRoll}
                      onChange={(e) => setNewRoll(e.target.value)}
                      placeholder="CS-2026-099"
                      className="w-full px-3.5 py-2.5 text-sm font-mono-num bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                    />
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="new-pass" className="block text-sm font-medium mb-1">Initial Password (min 8 chars)</label>
                <input
                  id="new-pass"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#F6F5F2] border border-[#D8D4CB] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreateUser(false)}
                  className="px-4 py-2 text-sm font-medium text-[#434B54] hover:text-[#161B22] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUser}
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7377] hover:bg-[#0A5B5E] rounded-lg cursor-pointer"
                >
                  {savingUser ? 'Creating...' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
