import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../../../../../shared/core/i18n/index.js';
import { listGatewaySshConnections, resolveGatewaySshAlias, testRemoteGatewayConnection } from '../../../gatewayApi';
import type { AddRemoteGatewayConnectionRequest, SshConnectionOption } from '../../../types/backend';
import type { GatewayManagementTargetDTO, RemoteGatewayTestResultDTO } from '../../../types/protocol_generated/boxteam/gateway/v2/public';
import { errorSummary } from '../../../utils/errorMessage';
import { parsePortLiteral } from '../portLiteral';

export interface ManualSshForm {
  name: string; host: string; port: string; username: string; privateKeyPath: string; remoteGatewayPort: string;
}

export function buildManualSshConnectionRequest(form: ManualSshForm): AddRemoteGatewayConnectionRequest {
  const host = form.host.trim(), username = form.username.trim(), privateKeyPath = form.privateKeyPath.trim();
  if (!host) throw new Error(t('gateway.connection.hostRequired'));
  if (!username) throw new Error(t('gateway.connection.usernameRequired'));
  if (!privateKeyPath) throw new Error(t('gateway.connection.privateKeyPathRequired'));
  return { name: form.name.trim() || null, host, username, private_key_path: privateKeyPath,
    port: parsePortLiteral(form.port, t('gateway.connection.sshPort')),
    remote_gateway_port: parsePortLiteral(form.remoteGatewayPort, t('gateway.connection.remoteGatewayPort')) };
}

export function buildSelectedSshConnectionRequest(connection: SshConnectionOption, remoteGatewayPort = '8014'): AddRemoteGatewayConnectionRequest {
  const remote_gateway_port = parsePortLiteral(remoteGatewayPort, t('gateway.connection.remoteGatewayPort'));
  if (connection.source === 'boxteam') return { connection_id: connection.connection_id, remote_gateway_port };
  if (connection.ssh_config_host) return { ssh_config_host: connection.ssh_config_host, remote_gateway_port };
  throw new Error(t('gateway.connection.missingSshConfiguration', connection.label));
}

export function GatewayConnectionEditor({ apiPort, existing, signal, onSave, onCancel, onReload }: {
  apiPort: number; existing?: GatewayManagementTargetDTO; signal: AbortSignal;
  onSave: (name: string, connection: AddRemoteGatewayConnectionRequest | undefined, expectedRevision?: string) => Promise<void>;
  onCancel: () => void; onReload: () => void;
}) {
  // 已打开草稿固定原始版本，WS 更新不能覆盖输入或替换 CAS 基线。
  const [baseline] = useState(existing);
  const [form, setForm] = useState<ManualSshForm>(() => ({ name: existing?.name ?? '', host: existing?.host ?? '',
    port: String(existing?.port ?? 22), username: existing?.username ?? '', privateKeyPath: existing?.private_key_path ?? '',
    remoteGatewayPort: String(existing?.remote_gateway_port ?? 8014) }));
  const [alias, setAlias] = useState(existing?.ssh_config_host ?? '');
  const [manual, setManual] = useState(!!existing && !existing.ssh_config_host);
  const [choices, setChoices] = useState<SshConnectionOption[]>([]);
  const [query, setQuery] = useState('');
  const [configPath, setConfigPath] = useState('');
  const [aliasesVersion, setAliasesVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [resolved, setResolved] = useState<SshConnectionOption>();
  const [listError, setListError] = useState<unknown>();
  const [aliasError, setAliasError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [result, setResult] = useState<RemoteGatewayTestResultDTO>();
  const test = useRef<AbortController>();
  const id = useId();
  const changedElsewhere = !!baseline && baseline.configuration_revision !== existing?.configuration_revision;
  const resetTest = () => { test.current?.abort(); setResult(undefined); setError(undefined); };
  useEffect(() => () => test.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController(), requestSignal = AbortSignal.any([controller.signal, signal]);
    setLoading(true); setListError(undefined);
    listGatewaySshConnections(apiPort, requestSignal).then(value => {
      if (requestSignal.aborted) return;
      setChoices(value.items.filter(item => item.source === 'ssh_config')); setConfigPath(value.config_path);
    }, cause => { if (!requestSignal.aborted) setListError(cause); }).finally(() => { if (!requestSignal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [apiPort, signal, aliasesVersion]);
  useEffect(() => {
    setResolved(undefined); setAliasError(undefined);
    if (!alias || manual) return;
    const controller = new AbortController(), requestSignal = AbortSignal.any([controller.signal, signal]);
    resolveGatewaySshAlias(apiPort, alias, requestSignal).then(value => {
      if (!requestSignal.aborted) { setResolved(value); setAliasError(undefined); }
    }, cause => { if (!requestSignal.aborted) setAliasError(cause); });
    return () => controller.abort();
  }, [apiPort, alias, manual, signal, aliasesVersion]);
  const connection = (): AddRemoteGatewayConnectionRequest => manual ? buildManualSshConnectionRequest(form)
    : buildSelectedSshConnectionRequest({ connection_id: `ssh-config:${alias}`, source: 'ssh_config', label: alias, ssh_config_host: alias || undefined }, form.remoteGatewayPort);
  const sourceChanged = () => !baseline || alias !== (baseline.ssh_config_host ?? '') || manual !== !baseline.ssh_config_host
    || form.remoteGatewayPort !== String(baseline.remote_gateway_port) || manual && (form.host !== baseline.host
      || form.port !== String(baseline.port) || form.username !== baseline.username || form.privateKeyPath !== (baseline.private_key_path ?? ''));
  const save = async () => {
    setError(undefined);
    try {
      const name = form.name.trim() || (manual ? form.host.trim() : alias);
      if (!name) throw new Error(t('gateway.connections.nameRequired'));
      const payload = sourceChanged() ? connection() : undefined;
      setBusy('save'); await onSave(name, payload, baseline?.configuration_revision);
    } catch (cause) { if (!signal.aborted) setError(cause); }
    finally { if (!signal.aborted) setBusy(undefined); }
  };
  const probe = async () => {
    resetTest();
    const controller = new AbortController(); test.current = controller;
    const requestSignal = AbortSignal.any([controller.signal, signal]);
    try {
      const payload = connection(); setBusy('test');
      const value = await testRemoteGatewayConnection(apiPort, { connection: { ...payload, name: payload.name ?? undefined }, gateway_connection_id: baseline?.gateway_connection_id }, requestSignal);
      if (!requestSignal.aborted) setResult(value);
    } catch (cause) { if (!requestSignal.aborted) setError(cause); }
    finally { if (test.current === controller && !signal.aborted) setBusy(undefined); }
  };
  const field = (key: keyof ManualSshForm, label: string, required = true) => <label htmlFor={`${id}-${key}`}>{label}
    <input id={`${id}-${key}`} required={required} value={form[key]} disabled={signal.aborted || !!busy} autoComplete="off"
      onChange={event => { if (key !== 'name') resetTest(); setForm({ ...form, [key]: event.target.value }); }} /></label>;
  const filtered = choices.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  return <form className="gateway-connection-editor" tabIndex={-1} onSubmit={event => { event.preventDefault(); void save(); }} aria-busy={!!busy}>
    {changedElsewhere ? <p role="status">{t('gateway.connections.changedElsewhere')} <button type="button" disabled={signal.aborted || !!busy || !existing} onClick={onReload}>{t('gateway.connections.reloadDraft')}</button></p> : null}
    {field('name', t('gateway.connection.connectionName'), false)}
    <label htmlFor={`${id}-source`}>{t('gateway.connections.sshSource')}
      <select id={`${id}-source`} value={manual ? 'manual' : 'config'} disabled={signal.aborted || !!busy} onChange={event => { resetTest(); setManual(event.target.value === 'manual'); }}>
        <option value="config">{t('gateway.connections.sshConfig')}</option><option value="manual">{t('gateway.connection.manualSsh')}</option>
      </select>
    </label>
    {!manual ? <>
      <label htmlFor={`${id}-search`}>{t('gateway.connections.searchAliases')}<input id={`${id}-search`} type="search" value={query} disabled={signal.aborted || !!busy} onChange={event => setQuery(event.target.value)} /></label>
      <label htmlFor={`${id}-alias`}>{t('gateway.connection.sshHost')}
        <select id={`${id}-alias`} value={alias} required disabled={signal.aborted || !!busy || loading} onChange={event => { resetTest(); setAlias(event.target.value); }}>
          <option value="">{t(loading ? 'gateway.control.loadingPage' : 'gateway.connection.selectSshConnection')}</option>
          {alias && !filtered.some(item => item.ssh_config_host === alias) ? <option value={alias}>{alias}</option> : null}
          {filtered.map(item => <option key={item.connection_id} value={item.ssh_config_host ?? ''}>{item.label}</option>)}
        </select>
      </label>
      <small>{t('gateway.connections.sshConfigOrigin', configPath || '~/.ssh/config')}</small>
      {resolved ? <small>{resolved.username}@{resolved.host}:{resolved.port}</small> : null}
      {listError ? <p role="alert" className="failure-summary">{errorSummary(listError)}</p> : null}
      {aliasError ? <p role="alert" className="failure-summary">{errorSummary(aliasError)}</p> : null}
      {!loading && !choices.length && !listError ? <p>{t('gateway.connections.noAliases')}</p> : null}
      <button type="button" className="gateway-connection-text-action" disabled={signal.aborted || !!busy || loading} onClick={() => { resetTest(); setAliasesVersion(value => value + 1); }}>{t('gateway.connections.refreshAliases')}</button>
    </> : <>{field('host', t('gateway.connection.sshHost'))}{field('username', t('gateway.connection.username'))}
      {field('privateKeyPath', t('gateway.connection.privateKeyPath'))}
      <details><summary>{t('gateway.connections.sshAdvanced')}</summary>{field('port', t('gateway.connection.sshPort'))}</details></>}
    {field('remoteGatewayPort', t('gateway.connection.remoteGatewayPort'))}
    <small>{t('gateway.connections.authenticationHint')}</small>
    {error ? <p className="failure-summary" role="alert">{errorSummary(error)}</p> : null}
    {busy ? <p role="status">{t(busy === 'save' ? 'gateway.connections.saving' : 'gateway.connections.testing')}</p> : null}
    {result ? <div className="gateway-connection-test" role="status"><dl>{result.stages.map(stage => <div key={stage.stage}>
      <dt>{t(`gateway.connections.stage.${stage.stage}`)}</dt><dd><span className={`codicon codicon-${stage.status === 'passed' ? 'pass' : stage.status === 'failed' ? 'error' : 'circle-slash'}`} aria-hidden="true" /> {stage.detail} <small>{stage.elapsed_ms} ms</small></dd>
    </div>)}</dl><small>{t('gateway.connections.testSnapshot', result.elapsed_ms)}</small></div> : null}
    <div className="gateway-connection-form-actions">
      <button type="submit" className="primary" disabled={signal.aborted || !!busy || changedElsewhere}>{t(baseline ? 'gateway.connections.save' : 'gateway.connections.addAndConnect')}</button>
      <button type="button" disabled={signal.aborted || !!busy} onClick={() => void probe()}>{t('gateway.connections.test')}</button>
      {busy === 'test' ? <button type="button" onClick={() => { test.current?.abort(); setBusy(undefined); }}>{t('gateway.connection.cancel')}</button>
        : <button type="button" disabled={signal.aborted || !!busy} onClick={onCancel}>{t('gateway.connection.cancel')}</button>}
    </div>
  </form>;
}
