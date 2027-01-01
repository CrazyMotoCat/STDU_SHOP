'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { auth, RequestError } from './catalog/products/api';
import {
  readCsrfToken,
  readStaffAuthority,
  sameStaffAuthority,
  StaffAuthorityChanged,
  submitStaffCommand,
  type StaffAuthority,
} from './staff-authority';
import {
  availableStaffSections,
  type StaffNavigationSession,
} from './sections';
import styles from './workspace.module.css';

export default function StaffHome() {
  const [session, setSession] = useState<StaffNavigationSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [passwordForm, setPasswordForm] = useState(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const authority = useRef<StaffAuthority | null>(null);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setChecking(true);
    setSession(null);
    setPasswordForm(false);
    authority.current = null;
    try {
      const confirmed = await readStaffAuthority();
      if (current === generation.current) {
        authority.current = confirmed;
        setSession(confirmed.session);
      }
    } catch (caught) {
      if (current !== generation.current) return;
      if (!(caught instanceof RequestError && caught.status === 401))
        setError('Не удалось проверить сессию. Повторите проверку.');
    } finally {
      if (current === generation.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => {
      if (!locked.current) void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      generation.current++;
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  async function action(run: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    generation.current++;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await run();
    } catch (caught) {
      setError(
        caught instanceof RequestError ||
          caught instanceof StaffAuthorityChanged
          ? caught.message
          : 'Операция не подтверждена. Проверьте сессию перед повтором.',
      );
      await refresh();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await action(async () => {
      try {
        const csrf = await readCsrfToken('LOGIN');
        await submitStaffCommand(
          auth + '/login',
          'POST',
          {
            email: data.get('email'),
            password: data.get('password'),
          },
          csrf,
        );
      } finally {
        form.reset();
      }
      await refresh();
    });
  }
  async function confirmedCommand(
    path: string,
    method: 'POST' | 'PUT',
    body: unknown,
  ) {
    const previous = authority.current;
    const latest = await readStaffAuthority();
    if (!sameStaffAuthority(previous, latest))
      throw new StaffAuthorityChanged();
    await submitStaffCommand(path, method, body, latest.csrf);
  }
  async function logout() {
    await action(async () => {
      await confirmedCommand(auth + '/logout', 'POST', {});
      setSession(null);
      setPasswordForm(false);
      await refresh();
    });
  }
  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get('newPassword') !== data.get('confirmPassword')) {
      setError('Новый пароль и подтверждение не совпадают.');
      return;
    }
    await action(async () => {
      try {
        await confirmedCommand(auth + '/me/password', 'PUT', {
          currentPassword: data.get('currentPassword'),
          newPassword: data.get('newPassword'),
        });
      } finally {
        form.reset();
      }
      setPasswordForm(false);
      await refresh();
      setNotice('Пароль изменён.');
    });
  }

  return (
    <main className={styles.shell}>
      <header>
        <p className={styles.eyebrow}>STDU · STAFF</p>
        <h1>Рабочее место сотрудника</h1>
        <a href="/catalog">Публичный каталог</a>
      </header>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {checking ? (
        <p role="status">Проверка сессии…</p>
      ) : !session ? (
        <section className={styles.card}>
          <h2>Вход сотрудника</h2>
          <form onSubmit={login}>
            <label>
              Email
              <input
                name="email"
                type="email"
                autoComplete="username"
                required
              />
            </label>
            <label>
              Пароль
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            </label>
            <button disabled={busy}>Войти</button>
          </form>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            Проверить сессию
          </button>
        </section>
      ) : (
        <>
          {!session.passwordChangeRequired && !passwordForm && (
            <nav aria-label="Разделы рабочего места" className={styles.card}>
              <h2>Доступные разделы</h2>
              {availableStaffSections(session).length ? (
                <ul>
                  {availableStaffSections(session).map((section) => (
                    <li key={section.id}>
                      <a href={section.href}>{section.label}</a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Для вашей роли нет доступных разделов.</p>
              )}
            </nav>
          )}
          {(session.passwordChangeRequired || passwordForm) && (
            <section className={styles.card}>
              <h2>
                {session.passwordChangeRequired
                  ? 'Смените временный пароль'
                  : 'Изменить пароль'}
              </h2>
              <form onSubmit={changePassword}>
                <label>
                  Текущий пароль
                  <input
                    name="currentPassword"
                    type="password"
                    autoComplete="current-password"
                    required
                  />
                </label>
                <label>
                  Новый пароль
                  <input
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                  />
                </label>
                <label>
                  Повторите новый пароль
                  <input
                    name="confirmPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                  />
                </label>
                <button disabled={busy}>Изменить пароль</button>
              </form>
            </section>
          )}
          <div className={styles.actions}>
            {!session.passwordChangeRequired && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setPasswordForm(!passwordForm)}
              >
                {passwordForm ? 'Отмена' : 'Изменить пароль'}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void logout()}>
              Выйти
            </button>
          </div>
        </>
      )}
    </main>
  );
}
