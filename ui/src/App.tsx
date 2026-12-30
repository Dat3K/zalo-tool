import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppStateResponse, BatchDetail, SessionState, UpdateState } from '../../shared/types';
import {
  checkUpdate,
  createBatch,
  downloadUpdate,
  errorText,
  fetchState,
  fetchUpdate,
  getBatch,
  installUpdate,
  logoutSession,
  shutdownApp,
} from './api';
import { HistoryView } from './components/HistoryView';
import { ImportStep } from './components/ImportStep';
import { LoginPanel } from './components/LoginPanel';
import { PreviewStep } from './components/PreviewStep';
import { ReportView } from './components/ReportView';
import { TemplateStep } from './components/TemplateStep';
import { UpdateBanner, UpdateInstallingScreen } from './components/UpdateBanner';
import { Notice } from './components/bits';

type MainView = 'active' | 'history' | 'history-detail';
type WizardStep = 'import' | 'template' | 'preview';

const SEND_WIZARD_STEPS: { key: WizardStep; label: string }[] = [
  { key: 'import', label: '1. Danh sách' },
  { key: 'template', label: '2. Mẫu tin & tệp' },
  { key: 'preview', label: '3. Xem trước & gửi' },
];

const FRIEND_WIZARD_STEPS: { key: WizardStep; label: string }[] = [
  { key: 'template', label: '1. Lời chào kết bạn' },
  { key: 'preview', label: '2. Xem trước & gửi' },
];

export default function App() {
  const [state, setState] = useState<AppStateResponse | null>(null);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [detail, setDetail] = useState<BatchDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [view, setView] = useState<MainView>('active');
  const [historyDetail, setHistoryDetail] = useState<BatchDetail | null>(null);
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [step, setStep] = useState<WizardStep>('import');
  const [creating, setCreating] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [shutdownBusy, setShutdownBusy] = useState(false);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [updateBusyAction, setUpdateBusyAction] = useState<'check' | 'download' | 'install' | null>(null);
  const [installingVersion, setInstallingVersion] = useState<string | null>(null);
  const stepBatchRef = useRef<string | null>(null);

  const activeBatchId = state?.activeBatch?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await fetchState();
        if (!cancelled) setState(next);
      } catch (err) {
        if (!cancelled) setInitialError(errorText(err, 'Không tải được ứng dụng'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const next = await fetchState();
          if (!stopped) {
            setState(next);
            setInitialError(null);
          }
        } catch {
          // Transient polling errors keep the last known state.
        }
      })();
    }, 1800);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const status = state?.update.status;
    if (status !== 'downloading' && status !== 'checking') return;
    let stopped = false;
    const timer = setInterval(() => {
      void fetchUpdate()
        .then((next) => {
          if (!stopped) {
            setState((previous) => (previous ? { ...previous, update: next } : previous));
          }
        })
        .catch(() => {
          // Polling errors are retried on the next tick.
        });
    }, 400);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [state?.update.status]);

  useEffect(() => {
    if (!activeBatchId || detail?.id === activeBatchId) return;
    let cancelled = false;
    setDetailError(null);
    setDetailLoading(true);
    getBatch(activeBatchId)
      .then((loaded) => {
        if (!cancelled) setDetail(loaded);
      })
      .catch((err) => {
        if (!cancelled) setDetailError(errorText(err, 'Không tải được đợt gửi'));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeBatchId, detail?.id]);

  useEffect(() => {
    if (!detail || detail.status !== 'running') return;
    let cancelled = false;
    const batchId = detail.id;
    const timer = setInterval(() => {
      getBatch(batchId)
        .then((updated) => {
          if (!cancelled) setDetail((previous) => (previous && previous.id === updated.id ? updated : previous));
        })
        .catch(() => {
          // Polling errors are retried on the next tick.
        });
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [detail?.id, detail?.status]);

  useEffect(() => {
    if (!detail || detail.status !== 'draft') {
      stepBatchRef.current = null;
      return;
    }
    if (stepBatchRef.current === detail.id) return;
    stepBatchRef.current = detail.id;
    if (detail.recipients.length === 0) setStep('import');
    else if (detail.template.trim() === '') setStep('template');
    else setStep('preview');
  }, [detail?.id, detail?.status]);

  const handleSessionUpdate = useCallback((session: SessionState) => {
    setState((previous) => (previous ? { ...previous, session } : previous));
  }, []);

  async function loadActiveDetail() {
    if (!activeBatchId) return;
    setDetailError(null);
    try {
      const loaded = await getBatch(activeBatchId);
      setDetail(loaded);
    } catch (err) {
      setDetailError(errorText(err, 'Không tải được đợt gửi'));
    }
  }

  async function handleNewBatch() {
    setCreating(true);
    setGlobalError(null);
    try {
      const created = await createBatch();
      stepBatchRef.current = null;
      setDetail(created);
      setView('active');
      setStep('import');
    } catch (err) {
      setGlobalError(errorText(err, 'Không tạo được đợt gửi mới'));
    } finally {
      setCreating(false);
    }
  }

  async function handleLogout() {
    if (!window.confirm('Đăng xuất Zalo và xoá phiên đăng nhập đã lưu trên máy?')) return;
    try {
      const session = await logoutSession();
      setState((previous) => (previous ? { ...previous, session, limits: null } : previous));
      setDetail(null);
      setHistoryDetail(null);
      setHistoryError(null);
      setView('active');
      stepBatchRef.current = null;
    } catch (err) {
      setGlobalError(errorText(err, 'Không đăng xuất được'));
    }
  }

  async function handleShutdown() {
    if (!window.confirm('Thoát ứng dụng? Tiến độ đợt gửi đang chạy sẽ được lưu để tiếp tục sau.')) return;
    setShutdownBusy(true);
    setGlobalError(null);
    try {
      await shutdownApp();
      setShutdownDone(true);
    } catch (err) {
      setGlobalError(errorText(err, 'Không thoát được ứng dụng'));
      setShutdownBusy(false);
    }
  }

  function applyUpdate(next: UpdateState) {
    setState((previous) => (previous ? { ...previous, update: next } : previous));
  }

  async function handleCheckUpdate() {
    if (updateBusyAction) return;
    setUpdateBusyAction('check');
    setGlobalError(null);
    try {
      applyUpdate(await checkUpdate());
    } catch (err) {
      setGlobalError(errorText(err, 'Không kiểm tra được cập nhật'));
    } finally {
      setUpdateBusyAction(null);
    }
  }

  async function handleDownloadUpdate() {
    if (updateBusyAction) return;
    setUpdateBusyAction('download');
    setGlobalError(null);
    try {
      applyUpdate(await downloadUpdate());
    } catch (err) {
      setGlobalError(errorText(err, 'Không tải được bản cập nhật'));
    } finally {
      setUpdateBusyAction(null);
    }
  }

  async function handleInstallUpdate() {
    if (updateBusyAction || !state) return;
    const targetVersion = state.update.latestVersion ?? 'mới';
    const running = state.activeBatch?.status === 'running';
    const prompt = running
      ? 'Cập nhật và khởi động lại ứng dụng? Đợt gửi đang chạy sẽ được tạm dừng và có thể tiếp tục sau khi mở lại.'
      : 'Cập nhật và khởi động lại ứng dụng?';
    if (!window.confirm(prompt)) return;
    setUpdateBusyAction('install');
    setGlobalError(null);
    try {
      const next = await installUpdate();
      applyUpdate(next);
      setInstallingVersion(next.latestVersion ?? targetVersion);
    } catch (err) {
      setGlobalError(errorText(err, 'Không cập nhật được ứng dụng'));
      setUpdateBusyAction(null);
    }
  }

  async function handleHistorySelect(id: string) {
    setHistoryLoadingId(id);
    setHistoryError(null);
    try {
      const loaded = await getBatch(id);
      setHistoryDetail(loaded);
      setView('history-detail');
    } catch (err) {
      setHistoryError(errorText(err, 'Không tải được báo cáo'));
    } finally {
      setHistoryLoadingId(null);
    }
  }

  async function handleOpenBatch(id: string) {
    setGlobalError(null);
    try {
      const loaded = await getBatch(id);
      if (loaded.status === 'completed') {
        setHistoryDetail(loaded);
        setView('history-detail');
      } else {
        setDetail(loaded);
        setView('active');
      }
    } catch (err) {
      setGlobalError(errorText(err, 'Không mở được đợt liên kết'));
    }
  }

  if (installingVersion) {
    return <UpdateInstallingScreen targetVersion={installingVersion} />;
  }

  if (shutdownDone) {
    return (
      <div className="shutdown-screen">
        <div className="card shutdown-card">
          <h1>Ứng dụng đã thoát</h1>
          <p className="muted">Bạn có thể đóng tab này. Tiến độ đợt gửi (nếu có) đã được lưu trong thư mục data/.</p>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="loading-screen">
        {initialError ? (
          <div className="card error-card">
            <h1>Không tải được ứng dụng</h1>
            <Notice kind="error">{initialError}</Notice>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setInitialError(null);
                void fetchState()
                  .then(setState)
                  .catch((err) => setInitialError(errorText(err, 'Không tải được ứng dụng')));
              }}
            >
              Thử lại
            </button>
          </div>
        ) : (
          <p className="muted">Đang tải ứng dụng...</p>
        )}
      </div>
    );
  }

  const session = state.session;
  const update = state.update;
  const updateDisabled =
    !update.configured ||
    updateBusyAction !== null ||
    update.status === 'checking' ||
    update.status === 'downloading' ||
    update.status === 'installing' ||
    update.status === 'ready';
  const effectiveStep: WizardStep = detail?.kind === 'friend_request' && step === 'import' ? 'template' : step;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <button
            type="button"
            className="brand"
            onClick={() => {
              if (session.loggedIn) setView('active');
            }}
          >
            <span className="brand-mark">Z</span>
            <span className="brand-text">
              <strong>Zalo Tool</strong>
              <span className="brand-sub">Gửi tin nhắn cá nhân hoá</span>
            </span>
          </button>

          {session.loggedIn && (
            <nav className="nav-tabs" aria-label="Điều hướng chính">
              <button
                type="button"
                className={`nav-tab${view === 'active' ? ' active' : ''}`}
                onClick={() => setView('active')}
              >
                Đợt gửi
              </button>
              <button
                type="button"
                className={`nav-tab${view === 'history' || view === 'history-detail' ? ' active' : ''}`}
                onClick={() => setView('history')}
              >
                Lịch sử
              </button>
            </nav>
          )}

          <div className="topbar-actions">
            {session.loggedIn && (
              <div className="account-chip">
                <span className="account-name">{session.account?.name || 'Tài khoản Zalo'}</span>
                {session.mock && <span className="mock-tag">Mock</span>}
              </div>
            )}
            {session.loggedIn && (
              <button type="button" className="btn btn-secondary btn-small" onClick={() => void handleLogout()}>
                Đăng xuất
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-small"
              disabled={shutdownBusy}
              onClick={() => void handleShutdown()}
            >
              {shutdownBusy ? 'Đang thoát...' : 'Thoát ứng dụng'}
            </button>
          </div>
        </div>
      </header>

      <main className="page">
        <UpdateBanner
          update={state.update}
          busy={updateBusyAction !== null}
          onCheck={() => void handleCheckUpdate()}
          onDownload={() => void handleDownloadUpdate()}
          onInstall={() => void handleInstallUpdate()}
        />
        {globalError && (
          <Notice kind="error">
            {globalError}{' '}
            <button type="button" className="link-button" onClick={() => setGlobalError(null)}>
              Đóng
            </button>
          </Notice>
        )}

        {!session.loggedIn ? (
          <LoginPanel session={session} onSessionUpdate={handleSessionUpdate} />
        ) : view === 'history' ? (
          <>
            {historyError && <Notice kind="error">{historyError}</Notice>}
            <HistoryView history={state.history} loadingId={historyLoadingId} onSelect={(id) => void handleHistorySelect(id)} />
          </>
        ) : view === 'history-detail' && historyDetail ? (
          <ReportView
            detail={historyDetail}
            readOnly
            onOpenBatch={(id) => void handleOpenBatch(id)}
            onBackToHistory={() => {
              setView('history');
              setHistoryDetail(null);
            }}
          />
        ) : (
          <>
            {detailError && (
              <Notice kind="error">
                {detailError}{' '}
                <button type="button" className="link-button" onClick={() => void loadActiveDetail()}>
                  Thử lại
                </button>
              </Notice>
            )}

            {detail && detail.status === 'draft' ? (
              <>
                <div className="wizard-steps" role="tablist" aria-label="Các bước soạn đợt gửi">
                  {(detail.kind === 'friend_request' ? FRIEND_WIZARD_STEPS : SEND_WIZARD_STEPS).map((item) => {
                    const enabled =
                      item.key === 'import'
                        ? true
                        : item.key === 'template'
                          ? detail.recipients.length > 0
                          : detail.recipients.length > 0 &&
                          detail.template.trim() !== '' &&
                          detail.templateErrors.length === 0;
                    const active = effectiveStep === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`wizard-step${active ? ' active' : ''}`}
                        disabled={!enabled}
                        onClick={() => setStep(item.key)}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                {effectiveStep === 'import' && detail.kind === 'send' && (
                  <ImportStep
                    detail={detail}
                    onDetailChange={setDetail}
                    onNext={() => setStep('template')}
                  />
                )}
                {effectiveStep === 'template' && (
                  <TemplateStep
                    detail={detail}
                    limits={state.limits}
                    onDetailChange={setDetail}
                    onBack={() => setStep('import')}
                    onNext={() => setStep('preview')}
                  />
                )}
                {effectiveStep === 'preview' && (
                  <PreviewStep
                    detail={detail}
                    minDelaySec={state.minDelaySec}
                    onDetailChange={setDetail}
                    onBack={() => setStep('template')}
                  />
                )}
              </>
            ) : detail ? (
              <ReportView
                detail={detail}
                onDetailChange={setDetail}
                onNewBatch={() => void handleNewBatch()}
                onOpenBatch={(id) => void handleOpenBatch(id)}
              />
            ) : creating || detailLoading ? (
              <div className="card welcome-card">
                <p className="muted">{creating ? 'Đang tạo đợt gửi mới...' : 'Đang tải đợt gửi...'}</p>
              </div>
            ) : (
              <div className="card welcome-card">
                <h1>Bắt đầu đợt gửi mới</h1>
                <p className="muted">
                  Tạo Đợt gửi để nhập danh sách Người nhận (bạn bè và người lạ), soạn Mẫu tin có placeholder và biến thể,
                  xem trước rồi gửi. Người chặn tin nhắn từ người lạ được tự động chuyển sang Đợt kết bạn riêng.
                </p>
                <ol className="welcome-steps">
                  <li>Nhập file CSV/Excel danh sách liên hệ (bạn bè và người lạ).</li>
                  <li>Soạn Mẫu tin và thêm ảnh/tệp đính kèm dùng chung.</li>
                  <li>Xem trước, đặt tốc độ gửi và xác nhận.</li>
                  <li>Theo dõi trạng thái từng Người nhận; tạm dừng / tiếp tục khi cần.</li>
                  <li>Người bị chặn tin nhắn người lạ sang Đợt kết bạn để gửi lời mời riêng.</li>
                </ol>
                <button
                  type="button"
                  className="btn btn-primary btn-large"
                  disabled={creating}
                  onClick={() => void handleNewBatch()}
                >
                  {creating ? 'Đang tạo...' : 'Bắt đầu đợt gửi mới'}
                </button>
              </div>
            )}
          </>
        )}
      </main>

      <footer className="app-footer">
        <span className="footer-left">
          <span>Zalo Tool v{state.appVersion}</span>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            disabled={updateDisabled}
            title={
              !update.configured
                ? 'Chưa cấu hình nguồn cập nhật (zaloTool.updateUrl trong package.json)'
                : update.status === 'ready'
                  ? 'Bản cập nhật đã được tải sẵn'
                  : 'Kiểm tra bản cập nhật mới'
            }
            onClick={() => void handleCheckUpdate()}
          >
            {updateBusyAction === 'check' || update.status === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
          </button>
        </span>
        <span>Dữ liệu được lưu cục bộ trên máy này</span>
      </footer>
    </div>
  );
}
