import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  Connection,
  Environment,
  JumpServerAsset,
  JumpServerConfigSummary,
  ParsedConnectionPayload,
} from '@/types';
import { ApiError, api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace';

interface JumpServerModalProps {
  open: boolean;
  initialTab?: 'assets' | 'paste';
  targetConnectionId?: string | null;
  environments: Environment[];
  connections: Connection[];
  activeEnvId: string;
  onClose: () => void;
  onDone: () => void;
}

export const JumpServerModal: React.FC<JumpServerModalProps> = ({
  open,
  initialTab = 'assets',
  targetConnectionId = null,
  environments,
  connections,
  activeEnvId,
  onClose,
  onDone,
}) => {
  const { pushToast } = useWorkspaceStore();
  const [tab, setTab] = useState<'assets' | 'paste'>(initialTab);

  // JumpServer API config
  const [cfgSummary, setCfgSummary] = useState<JumpServerConfigSummary | null>(null);
  const [editingCfg, setEditingCfg] = useState(false);
  const [baseURL, setBaseURL] = useState('https://jumpserver.xjjk.com');
  const [keyID, setKeyID] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [skipTLS, setSkipTLS] = useState(true);
  const [proxyURL, setProxyURL] = useState('');
  const [preferReusable, setPreferReusable] = useState(true);
  const [savingCfg, setSavingCfg] = useState(false);
  const [testingCfg, setTestingCfg] = useState(false);
  const [profileHint, setProfileHint] = useState('');

  // Asset sync & selection
  const [search, setSearch] = useState('');
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [assets, setAssets] = useState<JumpServerAsset[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [selectedAccounts, setSelectedAccounts] = useState<Record<string, string>>({});
  const [targetEnvId, setTargetEnvId] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [importing, setImporting] = useState(false);

  // Smart paste / credential refresh
  const [pasteText, setPasteText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parsed, setParsed] = useState<ParsedConnectionPayload | null>(null);
  const [pasteMode, setPasteMode] = useState<'update' | 'create'>(
    targetConnectionId ? 'update' : 'create'
  );
  const [pasteUpdateConnId, setPasteUpdateConnId] = useState(targetConnectionId || '');
  const [pasteCreateEnvId, setPasteCreateEnvId] = useState('');
  const [pasteCreateName, setPasteCreateName] = useState('');
  const [applyingPaste, setApplyingPaste] = useState(false);

  const defaultProdEnvId = useMemo(() => {
    const prod = environments.find((e) => e.level === 'prod');
    return prod?.id || activeEnvId || environments[0]?.id || '';
  }, [environments, activeEnvId]);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setMfaRequired(false);
    setMfaCode('');
    setParsed(null);
    setPasteText('');
    setPasteMode(targetConnectionId ? 'update' : 'create');
    setPasteUpdateConnId(targetConnectionId || connections[0]?.id || '');
    setPasteCreateEnvId(defaultProdEnvId);
    setTargetEnvId(defaultProdEnvId);
    setProfileHint('');

    api
      .jumpServerGetConfig()
      .then((res) => {
        setCfgSummary(res);
        setBaseURL(res.base_url || 'https://jumpserver.xjjk.com');
        setSkipTLS(res.skip_tls_verify ?? true);
        setProxyURL(res.proxy_url || '');
        setPreferReusable(res.configured ? Boolean(res.prefer_reusable) : true);
        setEditingCfg(!res.configured);
        if (res.configured) {
          void fetchAssets('');
        }
      })
      .catch(() => {
        setEditingCfg(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, targetConnectionId]);

  if (!open) return null;

  const fetchAssets = async (kw: string) => {
    setLoadingAssets(true);
    try {
      const res = await api.jumpServerListAssets(kw);
      const list = res.assets || [];
      setAssets(list);
      const accMap: Record<string, string> = {};
      list.forEach((a) => {
        if (a.accounts && a.accounts.length > 0) {
          const readonlyAcc = a.accounts.find((x) =>
            (x.username + x.name).toLowerCase().includes('read')
          );
          const chosen = readonlyAcc || a.accounts[0];
          accMap[a.id] = chosen.alias || chosen.id || chosen.username;
        }
      });
      setSelectedAccounts((prev) => ({ ...accMap, ...prev }));
    } catch (e) {
      pushToast({ kind: 'error', title: '拉取 JumpServer 资产失败', detail: (e as Error).message });
    } finally {
      setLoadingAssets(false);
    }
  };

  const handleSaveAndTestConfig = async () => {
    setSavingCfg(true);
    setTestingCfg(true);
    try {
      await api.jumpServerSaveConfig({
        base_url: baseURL.trim(),
        skip_tls_verify: skipTLS,
        proxy_url: proxyURL.trim(),
        prefer_reusable: preferReusable,
        key_id: keyID.trim() || undefined,
        secret_key: secretKey.trim() || undefined,
      });
      const testRes = await api.jumpServerTest();
      const uname = testRes.profile?.name || testRes.profile?.username || '已验证';
      setProfileHint(`当前登录账号：${uname}`);
      setEditingCfg(false);
      setKeyID('');
      setSecretKey('');
      const refreshed = await api.jumpServerGetConfig();
      setCfgSummary(refreshed);
      pushToast({ kind: 'success', title: 'JumpServer 连接验证成功', detail: uname });
      await fetchAssets(search);
    } catch (e) {
      pushToast({ kind: 'error', title: '配置或认证失败', detail: (e as Error).message });
    } finally {
      setSavingCfg(false);
      setTestingCfg(false);
    }
  };

  const selectedAssets = assets.filter((a) => selectedIds[a.id]);

  const handleImportSelected = async () => {
    if (selectedAssets.length === 0) return;
    setImporting(true);
    try {
      const res = await api.jumpServerImport({
        env_id: targetEnvId || defaultProdEnvId,
        mfa_code: mfaCode.trim(),
        items: selectedAssets.map((a) => ({
          asset_id: a.id,
          asset_name: a.name,
          type: a.devdock_type,
          protocol: a.protocol,
          account:
            selectedAccounts[a.id] ||
            a.accounts?.[0]?.alias ||
            a.accounts?.[0]?.id ||
            a.accounts?.[0]?.username ||
            'root',
          db_name: a.db_name || '',
          address: a.address,
          port: a.port,
        })),
      });
      const total = (res.created?.length || 0) + (res.updated?.length || 0);
      pushToast({
        kind: 'success',
        title: `已导入 ${total} 个 JumpServer 生产连接`,
        detail: '已自动开启只读保护，后续过期可直接在连接卡片一键刷新令牌',
      });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.mfaRequired) {
        setMfaRequired(true);
        pushToast({
          kind: 'warning',
          title: '需要 MFA 动态验证码',
          detail: '请输入手机 Authenticator 的 6 位验证码后重试',
        });
      } else {
        pushToast({ kind: 'error', title: '导入失败', detail: (e as Error).message });
      }
    } finally {
      setImporting(false);
    }
  };

  const handleParseText = async () => {
    if (!pasteText.trim()) return;
    setParsing(true);
    try {
      const res = await api.parseConnectionText(pasteText);
      setParsed(res);
      if (!pasteCreateName.trim()) {
        setPasteCreateName(res.name || `${res.type.toUpperCase()} (${res.host || 'JumpServer'})`);
      }
    } catch (e) {
      pushToast({ kind: 'error', title: '识别失败', detail: (e as Error).message });
    } finally {
      setParsing(false);
    }
  };

  const handleApplyParsed = async () => {
    if (!parsed) return;
    setApplyingPaste(true);
    try {
      if (pasteMode === 'update') {
        const target = connections.find((c) => c.id === pasteUpdateConnId);
        if (!target) {
          pushToast({ kind: 'error', title: '请选择要更新的连接' });
          return;
        }
        await api.updateConnection(target.id, {
          env_id: target.env_id,
          type: target.type,
          name: target.name,
          tunnel_id: target.tunnel_id || '',
          config: {
            ...target.config,
            host: parsed.host || target.config.host,
            port: parsed.port || target.config.port,
            username: parsed.username || target.config.username,
            database: parsed.database || target.config.database,
          },
          password: parsed.password || undefined,
          token: target.type === 'es' && parsed.password ? parsed.password : undefined,
        });
        pushToast({ kind: 'success', title: `已更新连接凭证：${target.name}` });
      } else {
        const envObj = environments.find((e) => e.id === pasteCreateEnvId);
        await api.createConnection({
          env_id: pasteCreateEnvId || defaultProdEnvId,
          type: parsed.type || 'mysql',
          name: pasteCreateName.trim() || parsed.name || `${parsed.type} (${parsed.host})`,
          config: {
            host: parsed.host || '127.0.0.1',
            port: parsed.port || 3306,
            username: parsed.username || '',
            database: parsed.database || '',
            tls: Boolean(parsed.tls),
            read_only: envObj?.level === 'prod',
          },
          password: parsed.password || '',
          token: parsed.type === 'es' ? parsed.password || '' : '',
        });
        pushToast({ kind: 'success', title: '已识别并创建连接' });
      }
      onDone();
      onClose();
    } catch (e) {
      pushToast({ kind: 'error', title: '保存连接失败', detail: (e as Error).message });
    } finally {
      setApplyingPaste(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="devdock-glass devdock-pop flex max-h-[84vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3 shrink-0">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              JumpServer 接入与快捷识别
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 px-4 py-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setTab('assets')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium cursor-pointer transition-colors ${
              tab === 'assets'
                ? 'bg-[var(--bg-panel)] text-[var(--accent)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            API 拉取资产（支持 MFA）
          </button>
          <button
            type="button"
            onClick={() => setTab('paste')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium cursor-pointer transition-colors ${
              tab === 'paste'
                ? 'bg-[var(--bg-panel)] text-[var(--accent)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            整段文本 / 命令粘贴刷新
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {tab === 'assets' ? (
            <>
              {/* Access Key config block */}
              {cfgSummary?.configured && !editingCfg ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0" />
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text-primary)] truncate">
                        已绑定 {cfgSummary.base_url}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] font-mono-code">
                        Key: {cfgSummary.key_id_masked}
                        {cfgSummary.prefer_reusable ? ' · 优先申请可复用令牌' : ''}
                        {profileHint ? ` · ${profileHint}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={testingCfg}
                      onClick={async () => {
                        setTestingCfg(true);
                        try {
                          const r = await api.jumpServerTest();
                          setProfileHint(
                            `当前账号：${r.profile?.name || r.profile?.username || 'OK'}`
                          );
                          pushToast({ kind: 'success', title: 'JumpServer 签名验证通过' });
                        } catch (e) {
                          pushToast({
                            kind: 'error',
                            title: '验证失败',
                            detail: (e as Error).message,
                          });
                        } finally {
                          setTestingCfg(false);
                        }
                      }}
                      className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {testingCfg ? '验证中...' : '测试连通'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCfg(true)}
                      className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      修改密钥
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--text-primary)]">
                      配置 JumpServer 访问密钥（加密存于本地 Vault）
                    </span>
                    {cfgSummary?.configured && (
                      <button
                        type="button"
                        onClick={() => setEditingCfg(false)}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        取消
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        JumpServer 地址
                      </label>
                      <input
                        value={baseURL}
                        onChange={(e) => setBaseURL(e.target.value)}
                        placeholder="https://jumpserver.xjjk.com"
                        className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Access Key ID {cfgSummary?.has_secret ? '（留空沿用旧值）' : '*'}
                      </label>
                      <input
                        value={keyID}
                        onChange={(e) => setKeyID(e.target.value)}
                        placeholder="粘贴 JumpServer 生成的 ID"
                        className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        Secret {cfgSummary?.has_secret ? '（留空沿用旧值）' : '*'}
                      </label>
                      <input
                        type="password"
                        value={secretKey}
                        onChange={(e) => setSecretKey(e.target.value)}
                        placeholder="粘贴 Secret"
                        className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                        HTTP / SOCKS5 代理（可选，留空自动跟随 macOS 系统代理）
                      </label>
                      <input
                        value={proxyURL}
                        onChange={(e) => setProxyURL(e.target.value)}
                        placeholder="例如 http://127.0.0.1:17890 或 socks5://127.0.0.1:1080（留空自动探测）"
                        className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={skipTLS}
                          onChange={(e) => setSkipTLS(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        跳过内网自签名证书校验
                      </label>
                      <label
                        title="若 JumpServer 服务端允许可复用连接令牌，可获得更长有效期；服务端禁用时会自动降级为普通令牌"
                        className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={preferReusable}
                          onChange={(e) => setPreferReusable(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        优先申请可复用令牌
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={savingCfg}
                      onClick={() => void handleSaveAndTestConfig()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {savingCfg && <Loader2 className="h-3 w-3 animate-spin" />}
                      保存并拉取授权资产
                    </button>
                  </div>
                </div>
              )}

              {/* Search & Asset List */}
              {cfgSummary?.configured && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 flex-1 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 focus-within:border-[var(--accent)]">
                      <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void fetchAssets(search);
                        }}
                        placeholder="搜索生产资产名称或地址..."
                        className="w-full bg-transparent text-xs outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={loadingAssets}
                      onClick={() => void fetchAssets(search)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingAssets ? 'animate-spin' : ''}`} />
                      刷新资产
                    </button>
                  </div>

                  <div className="max-h-60 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] divide-y divide-[var(--border-subtle)]">
                    {assets.length === 0 ? (
                      <div className="py-8 text-center text-[var(--text-muted)]">
                        {loadingAssets
                          ? '正在拉取 JumpServer 已授权资产...'
                          : '暂无可导入的 MySQL / Redis / ES / SSH 资产，可尝试搜索关键词或点击刷新'}
                      </div>
                    ) : (
                      assets.map((asset) => {
                        const checked = Boolean(selectedIds[asset.id]);
                        return (
                          <div
                            key={asset.id}
                            onClick={() =>
                              setSelectedIds((prev) => ({ ...prev, [asset.id]: !prev[asset.id] }))
                            }
                            className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer transition-colors ${
                              checked ? 'bg-[var(--accent-soft)]/50' : 'hover:bg-[var(--bg-hover)]/60'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {}}
                                className="rounded accent-[var(--accent)]"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-medium text-[var(--text-primary)] truncate">
                                    {asset.name}
                                  </span>
                                  <span className="rounded bg-[var(--bg-sidebar)] px-1.5 py-0.5 font-mono-code text-[10px] uppercase text-[var(--text-muted)]">
                                    {asset.devdock_type}
                                  </span>
                                </div>
                                <div className="font-mono-code text-[10.5px] text-[var(--text-muted)] truncate">
                                  {asset.address}
                                  {asset.port ? `:${asset.port}` : ''}
                                  {asset.db_name ? ` · ${asset.db_name}` : ''}
                                </div>
                              </div>
                            </div>

                            <div
                              className="shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {asset.accounts && asset.accounts.length > 0 ? (
                                <select
                                  value={
                                    selectedAccounts[asset.id] ||
                                    asset.accounts[0].alias ||
                                    asset.accounts[0].id ||
                                    asset.accounts[0].username
                                  }
                                  onChange={(e) =>
                                    setSelectedAccounts((prev) => ({
                                      ...prev,
                                      [asset.id]: e.target.value,
                                    }))
                                  }
                                  className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] outline-none"
                                >
                                  {asset.accounts.map((acc) => {
                                    const accVal = acc.alias || acc.id || acc.username;
                                    return (
                                      <option key={acc.id || accVal} value={accVal}>
                                        {acc.name && acc.name !== acc.username
                                          ? `${acc.name} (${acc.username})`
                                          : acc.username}
                                      </option>
                                    );
                                  })}
                                </select>
                              ) : (
                                <input
                                  value={selectedAccounts[asset.id] || ''}
                                  onChange={(e) =>
                                    setSelectedAccounts((prev) => ({
                                      ...prev,
                                      [asset.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="授权账号名"
                                  className="h-7 w-28 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[11px] outline-none"
                                />
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* MFA prompt if required */}
                  {mfaRequired && (
                    <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3 space-y-2">
                      <div className="font-medium text-[var(--warning)]">
                        JumpServer 要求校验 6 位 MFA 动态验证码
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          autoFocus
                          maxLength={8}
                          value={mfaCode}
                          onChange={(e) => setMfaCode(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && mfaCode.trim()) {
                              void handleImportSelected();
                            }
                          }}
                          placeholder="输入 6 位 OTP 验证码"
                          className="h-8 w-44 rounded-md border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 font-mono-code text-xs tracking-widest outline-none focus:border-[var(--accent)]"
                        />
                        <span className="text-[11px] text-[var(--text-secondary)]">
                          本次会话通过后短期内无需重复输入
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Footer bar for asset import */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[var(--text-muted)]">导入到环境：</span>
                      <select
                        value={targetEnvId}
                        onChange={(e) => setTargetEnvId(e.target.value)}
                        className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-xs outline-none"
                      >
                        {environments.map((env) => (
                          <option key={env.id} value={env.id}>
                            {env.name} ({env.level.toUpperCase()})
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={importing || selectedAssets.length === 0}
                      onClick={() => void handleImportSelected()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {mfaRequired
                        ? `验证 MFA 并导入 (${selectedAssets.length})`
                        : `一键导入选中资产 (${selectedAssets.length})`}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  粘贴 JumpServer 网页弹框整段文本、CLI 命令（<span className="font-mono-code">mysql -h ...</span> / <span className="font-mono-code">redis-cli ...</span>）或连接 URI
                </label>
                <textarea
                  rows={4}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder={`示例：\n主机: jumpserver.xjjk.com\n端口: 33060\n用户名: xxx\n密码: xxx\n数据库: mall4cloud_saas_order`}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 font-mono-code text-[11px] outline-none focus:border-[var(--accent)]"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={parsing || !pasteText.trim()}
                    onClick={() => void handleParseText()}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {parsing ? '解析中...' : '识别连接字段'}
                  </button>
                </div>
              </div>

              {parsed && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3.5 space-y-3">
                  <div className="grid grid-cols-2 gap-2 font-mono-code text-[11px]">
                    <div>
                      <span className="text-[var(--text-muted)]">类型：</span>
                      <span className="uppercase font-semibold text-[var(--accent)]">{parsed.type}</span>
                    </div>
                    <div>
                      <span className="text-[var(--text-muted)]">端口：</span>
                      <span>{parsed.port || '-'}</span>
                    </div>
                    <div className="col-span-2 truncate">
                      <span className="text-[var(--text-muted)]">主机：</span>
                      <span>{parsed.host || '-'}</span>
                    </div>
                    <div className="truncate">
                      <span className="text-[var(--text-muted)]">用户名：</span>
                      <span>{parsed.username || '-'}</span>
                    </div>
                    <div className="truncate">
                      <span className="text-[var(--text-muted)]">密码：</span>
                      <span>{parsed.password ? '••••••••' : '（未检测到）'}</span>
                    </div>
                    {parsed.database && (
                      <div className="col-span-2 truncate">
                        <span className="text-[var(--text-muted)]">默认库：</span>
                        <span>{parsed.database}</span>
                      </div>
                    )}
                  </div>

                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          checked={pasteMode === 'update'}
                          onChange={() => setPasteMode('update')}
                          className="accent-[var(--accent)]"
                        />
                        覆盖更新已有连接凭证
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          checked={pasteMode === 'create'}
                          onChange={() => setPasteMode('create')}
                          className="accent-[var(--accent)]"
                        />
                        新建连接
                      </label>
                    </div>

                    {pasteMode === 'update' ? (
                      <select
                        value={pasteUpdateConnId}
                        onChange={(e) => setPasteUpdateConnId(e.target.value)}
                        className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs outline-none"
                      >
                        {connections.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.type.toUpperCase()} · {c.config.host})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={pasteCreateName}
                          onChange={(e) => setPasteCreateName(e.target.value)}
                          placeholder="连接名称"
                          className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs outline-none"
                        />
                        <select
                          value={pasteCreateEnvId}
                          onChange={(e) => setPasteCreateEnvId(e.target.value)}
                          className="h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs outline-none"
                        >
                          {environments.map((env) => (
                            <option key={env.id} value={env.id}>
                              {env.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={applyingPaste}
                        onClick={() => void handleApplyParsed()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        {applyingPaste && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {pasteMode === 'update' ? '立即刷新该连接凭证' : '立即创建连接'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
