import { useEffect, useState, useSyncExternalStore } from 'react';
import { t } from '../../../shared/core/i18n/index.js';
import { errorMessage } from '../../../web/src/utils/errorMessage.js';
import { gatewayWorkspaceKey } from '../../../web/src/api/workspaceIdentity.js';
import { revealWorkspaceFileEntry } from '../../../web/src/api/workspaceFilesystem.js';
import { localDownloadHandoffs } from '../../../web/src/utils/fileTransferHost.js';
import {
  controlWorkspaceUpload, fileTransferClientId, listWorkspaceFileTransfers,
  resumeServerFileTransfer, sendWorkspaceUpload, streamWorkspaceFileTransfers, type FileTransferView,
} from '../../../web/src/api/workspaceFileTransfers.js';
import { workspaceContext } from '../workspace/workspaceContext.js';
import css from './fileTransferView.css?text';

interface ObservedTransfer extends FileTransferView {
  workspace: string;
  workspaceName: string;
}

export function FileTransferViewPanel({ visible }: { visible: boolean }) {
  const environment = useSyncExternalStore(workspaceContext.subscribe, workspaceContext.getSnapshot);
  const handoffs = useSyncExternalStore(localDownloadHandoffs.subscribe, localDownloadHandoffs.getSnapshot);
  const [filter, setFilter] = useState('client');
  const [receipts, setReceipts] = useState<Record<string, ObservedTransfer[]>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [changing, setChanging] = useState<string | null>(null);
  const candidates = environment.workspaces.filter(workspace => workspace.status === 'ready');
  const targets = JSON.stringify(candidates
    .filter(workspace => filter === 'client' || filter === 'all' || gatewayWorkspaceKey(workspace) === filter)
    .map(workspace => [gatewayWorkspaceKey(workspace), workspace.name]));

  useEffect(() => {
    if (!visible) return;
    setReceipts({});
    setProblems({});
    const controller = new AbortController();
    const { signal } = controller;
    for (const [workspace, workspaceName] of JSON.parse(targets) as [string, string][]) {
      const observe = (event: FileTransferView) => {
        if (signal.aborted) return;
        setReceipts(previous => {
          const items = previous[workspace] ?? [];
          const index = items.findIndex(item => item.receipt.operation_id === event.receipt.operation_id);
          if (index !== -1 && items[index].receipt.receipt_revision >= event.receipt.receipt_revision) return previous;
          const next = items.filter((_, position) => position !== index);
          next.push({ ...event, workspace, workspaceName });
          next.sort((left, right) => right.receipt.queue_seq - left.receipt.queue_seq);
          return { ...previous, [workspace]: next.slice(0, 100) };
        });
      };
      void listWorkspaceFileTransfers(0, workspace, signal).then(snapshot => {
        if (signal.aborted) return;
        setReceipts(previous => ({ ...previous, [workspace]: snapshot.items.map(event => ({ ...event, workspace, workspaceName })) }));
        return streamWorkspaceFileTransfers(0, workspace, snapshot.after, observe, signal);
      }).catch(error => {
        if (!signal.aborted) {
          setReceipts(previous => ({ ...previous, [workspace]: [] }));
          setProblems(previous => ({ ...previous, [workspace]: errorMessage(error) }));
        }
      });
    }
    return () => controller.abort();
  }, [visible, targets]);

  const client = fileTransferClientId();
  const visibleOwners = new Set((JSON.parse(targets) as [string, string][]).map(([workspace]) => workspace));
  const items = [...visibleOwners].flatMap(owner => receipts[owner] ?? []).filter(item =>
    filter !== 'client' || item.client_id === client);
  const downloads = handoffs.filter(item => filter === 'client' || filter === 'all' || item.workspace === filter);
  const [clock, setClock] = useState(Date.now);
  const nextResume = Math.min(Infinity, ...items.map(item => (item.resume_after ?? 0) * 1000).filter(time => time > clock));
  useEffect(() => {
    if (!visible || !Number.isFinite(nextResume)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, nextResume - Date.now()) + 10);
    return () => window.clearTimeout(timer);
  }, [visible, nextResume]);
  const showError = (key: string, error: unknown) => setProblems(previous => ({ ...previous, [key]: errorMessage(error) }));

  function control(key: string, transfer: ObservedTransfer, action: 'pause' | 'cancel') {
    setChanging(key);
    void controlWorkspaceUpload(0, transfer.workspace, transfer.receipt.operation_id, action)
      .catch(error => showError(key, error)).finally(() => setChanging(null));
  }
  async function resume(key: string, transfer: ObservedTransfer, files: readonly File[], paths: readonly string[], retryPath?: string) {
    setChanging(key);
    try {
      const byPath = new Map(files.map(file => [file.webkitRelativePath || file.name, file]));
      const entries = paths.map(path => {
        const file = byPath.get(path);
        if (!file) throw new Error(t('fileTree.transfer.reselectSame'));
        return { file, name: file.name, relativePath: path };
      });
      await sendWorkspaceUpload(0, transfer.workspace, entries, { client_operation_id: transfer.receipt.operation_id }, undefined, retryPath);
    } catch (error) {
      showError(key, error);
    } finally {
      setChanging(null);
    }
  }
  async function resumeServer(key: string, transfer: ObservedTransfer, retryPath?: string) {
    setChanging(key);
    try {
      await resumeServerFileTransfer(0, transfer.workspace, transfer.receipt.operation_id, retryPath);
    } catch (error) { showError(key, error); }
    finally { setChanging(null); }
  }

  function chooseSource(key: string, transfer: ObservedTransfer, paths: readonly string[], retryPath?: string) {
    const label = t(retryPath ? 'fileTree.transfer.retry' : 'fileTree.transfer.reselect');
    if (paths.length === 0) return <button type="button" disabled={changing === key}
      onClick={() => void resume(key, transfer, [], paths, retryPath)}>{label}</button>;
    return <label>{label}<input type="file" multiple disabled={changing === key}
      ref={input => { if (paths.some(path => path.includes('/'))) input?.setAttribute('webkitdirectory', ''); }}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        if (files.length) void resume(key, transfer, files, paths, retryPath);
        event.currentTarget.value = '';
      }} /></label>;
  }

  return <div className="boxteam-file-transfers">
    <style>{css}</style>
    <div className="boxteam-file-transfers-filter">
      <select aria-label={t('fileTree.transfer.scope')} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="client">{t('fileTree.transfer.thisClient')}</option>
        <option value="all">{t('fileTree.transfer.allWorkspaces')}</option>
        {candidates.map(workspace => <option key={gatewayWorkspaceKey(workspace)} value={gatewayWorkspaceKey(workspace)}>{workspace.name}</option>)}
      </select>
    </div>
    <div className="boxteam-file-transfers-list">
      {[...visibleOwners].filter(owner => problems[owner]).map(owner => <p key={owner} role="alert">{problems[owner]}</p>)}
      {items.length === 0 && downloads.length === 0 && <p className="boxteam-file-transfers-empty">{t('fileTree.transfer.empty')}</p>}
      {downloads.map(download => <div key={download.id} className="boxteam-file-transfer boxteam-file-download">
        <span className="codicon codicon-cloud-download" aria-hidden="true" />
        <span className="boxteam-file-transfer-title" title={download.name}>{download.name}</span>
        <span className="boxteam-file-transfer-status">{t('fileTree.transfer.downloadHandoff')}</span>
      </div>)}
      {items.sort((left, right) => right.receipt.queue_seq - left.receipt.queue_seq).map(transfer => {
        const key = `${transfer.workspace}/${transfer.receipt.operation_id}`;
        const total = transfer.files.reduce((sum, file) => sum + file.size, 0);
        const confirmed = transfer.files.reduce((sum, file) => sum + file.confirmed, 0);
        const inReceive = transfer.receipt.state === 'receiving' || transfer.receipt.state === 'paused';
        const entryCount = transfer.files.length + transfer.empty_directories.length;
        const first = transfer.files[0]?.path ?? transfer.empty_directories[0]
          ?? transfer.receipt.items[0]?.path.split('/').at(-1) ?? transfer.directory;
        const state = transfer.receipt.error_code === 'transfer_expired' ? 'expired' : transfer.receipt.state;
        const waitingForSource = transfer.pause_requested && (transfer.resume_after ?? 0) * 1000 > clock;
        const status = waitingForSource ? t('fileTree.transfer.awaitingSource')
          : transfer.pause_requested ? t('fileTree.transfer.sourceDisconnected')
          : changing === key ? t('fileTree.transfer.changing') : t(`fileTree.transfer.state.${state}`);
        return <details key={key} className="boxteam-file-transfer">
          <summary title={`${transfer.workspaceName}\n${transfer.directory}\n${status}`}>
            <span className="codicon codicon-chevron-right" aria-hidden="true" />
            <span className="boxteam-file-transfer-title">{first}{entryCount > 1 ? ` +${entryCount - 1}` : ''}</span>
            <span className="boxteam-file-transfer-owner">{transfer.workspaceName}</span>
            {inReceive && total > 0 && <progress max={total} value={confirmed} aria-label={t('fileTree.transfer.confirmed')} />}
            <span className="boxteam-file-transfer-status">{status}</span>
          </summary>
          <div className="boxteam-file-transfer-detail">
            <div title={transfer.directory}>{transfer.directory}</div>
            {transfer.server_source && <div title={transfer.server_source}>{transfer.server_source}</div>}
            {transfer.files.map(file => <div key={file.path} title={file.path}>{file.path} · {file.confirmed.toLocaleString()}/{file.size.toLocaleString()} B</div>)}
            {transfer.empty_directories.map(path => <div key={path} title={path}>{path}/</div>)}
            {transfer.receipt.items.map(item => {
              const retry = transfer.receipt.kind === 'upload' && transfer.receipt.state === 'rejected'
                && (item.state === 'pending' || item.state === 'conflict');
              const relative = decodeURIComponent(item.path.slice(transfer.directory.length + 1));
              const files = transfer.original_paths.filter(path => path === relative || path.startsWith(`${relative}/`));
              return <div key={item.path} title={item.path}>
                {item.path} · {t(`fileTree.transfer.item.${item.state}`)}{item.error ? ` · ${item.error}` : ''}
                {retry && <div className="boxteam-file-transfer-actions">{transfer.server_source
                  ? <button type="button" disabled={changing === key} onClick={() => void resumeServer(key, transfer, item.path)}>{t('fileTree.transfer.retry')}</button>
                  : chooseSource(key, transfer, files, item.path)}</div>}
              </div>;
            })}
            {transfer.receipt.error_detail && <p role="alert">{transfer.receipt.error_detail}</p>}
            {transfer.receipt.state === 'rejected' && <button type="button" onClick={() => {
              void revealWorkspaceFileEntry(0, transfer.directory, transfer.workspace).catch(error => showError(key, error));
            }}>{t('fileTree.transfer.revealTarget')}</button>}
            {problems[key] && <p role="alert">{problems[key]}</p>}
            {inReceive && <div className="boxteam-file-transfer-actions">
              {transfer.receipt.state === 'receiving' && !transfer.pause_requested && <button type="button" disabled={changing === key} onClick={() => control(key, transfer, 'pause')}>{t('fileTree.transfer.pause')}</button>}
              {!waitingForSource && (transfer.server_source ? (transfer.receipt.state === 'paused' || transfer.pause_requested)
                && <button type="button" disabled={changing === key} onClick={() => void resumeServer(key, transfer)}>{t('fileTree.transfer.resumeServer')}</button>
              : chooseSource(key, transfer, transfer.files.map(file => file.path)))}
              <button type="button" disabled={changing === key} onClick={() => control(key, transfer, 'cancel')}>{t('fileTree.transfer.cancel')}</button>
            </div>}
          </div>
        </details>;
      })}
    </div>
  </div>;
}
