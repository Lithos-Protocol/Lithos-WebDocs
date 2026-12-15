import React, { useState } from 'react';
import { Callout, Modal } from '../DexV2/ui';
import d from '../DexV2/dexv2.module.css';
import * as api from './api';
import { getRememberApiKey, setRememberApiKey } from '../Dex/api';

/**
 * Client URL, API key and auto-refresh for the wallet page. The URL and key are shared by every section, so
 * changing them here changes them everywhere; the refresh period is the wallet's own.
 */
export default function WalletSettingsModal({ onClose, onSaved }) {
  const [base, setBase] = useState(() => api.getBaseUrl());
  const [key, setKey] = useState(() => api.getApiKey());
  const [remember, setRemember] = useState(() => getRememberApiKey());
  const [reveal, setReveal] = useState(false);
  const [refreshSecs, setRefreshSecs] = useState(() => api.getAutoRefresh());
  const [probe, setProbe] = useState(null);

  const test = async () => {
    api.setBaseUrl(base);
    setProbe({ state: 'running' });
    try {
      const r = await api.getVerifiedTokens();
      setProbe({ state: 'ok', msg: `Connected: the client lists ${r.tokens?.length ?? 0} verified tokens.` });
    } catch (e) {
      setProbe({ state: 'fail', msg: e?.message || 'Connection failed.' });
    }
  };

  const save = () => {
    api.setBaseUrl(base);
    api.setApiKey(key);
    setRememberApiKey(remember);
    api.setAutoRefresh(refreshSecs || 0);
    onSaved?.();
    onClose();
  };

  return (
    <Modal
      title="Wallet settings"
      icon="wallet"
      onClose={onClose}
      foot={
        <div className={d.modalFootRow}>
          <button type="button" className={d.ghostBtn} onClick={test} disabled={probe?.state === 'running'}>
            {probe?.state === 'running' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="button" className={`${d.cta} ${d.ctaCompact}`} onClick={save}>
            <span>Save</span>
          </button>
        </div>
      }
    >
      <div className={d.formField}>
        <div className={d.formLabelRow}>
          <label htmlFor="wallet-base-url">Client URL</label>
          <button
            type="button"
            className={d.quiet}
            onClick={() => {
              api.resetBaseUrl();
              setBase(api.getBaseUrl());
            }}
          >
            Reset
          </button>
        </div>
        <input
          id="wallet-base-url"
          className={d.textIn}
          value={base}
          onChange={(e) => setBase(e.target.value)}
          placeholder={api.getDefaultBaseUrl() || '(same origin)'}
          spellCheck={false}
        />
        <small className={d.fieldHint}>Shared with LithosDex, SigmaFi and every other section.</small>
      </div>

      <div className={d.formField}>
        <div className={d.formLabelRow}>
          <label htmlFor="wallet-api-key">API key</label>
          <button type="button" className={d.quiet} onClick={() => setReveal((v) => !v)}>
            {reveal ? 'Hide' : 'Show'}
          </button>
        </div>
        <input
          id="wallet-api-key"
          className={d.textIn}
          type={reveal ? 'text' : 'password'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Your client's api_key"
          autoComplete="off"
          spellCheck={false}
          data-autofocus
        />
        <small className={d.fieldHint}>Sent as the api_key header. Needed for everything on this page.</small>
      </div>

      <label className={d.switchRow}>
        <span>
          Save key in this browser
          <small>When off, the key is asked for again after a refresh.</small>
        </span>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        <i aria-hidden="true" />
      </label>

      <div className={d.formField}>
        <div className={d.formLabelRow}>
          <label htmlFor="wallet-refresh-secs">Auto-refresh interval</label>
          <span className={d.dimText}>seconds (0 = off)</span>
        </div>
        <input
          id="wallet-refresh-secs"
          className={d.textIn}
          type="number"
          min={0}
          max={api.MAX_REFRESH_SECONDS}
          value={refreshSecs}
          onChange={(e) => setRefreshSecs(Math.max(0, Math.min(api.MAX_REFRESH_SECONDS, Number(e.target.value) || 0)))}
        />
        <small className={d.fieldHint}>Re-reads balances, rewards and the arb stake on a timer.</small>
      </div>

      {probe?.state === 'ok' && (
        <Callout tone="good" icon="check">
          {probe.msg}
        </Callout>
      )}
      {probe?.state === 'fail' && (
        <Callout tone="bad" icon="alert">
          {probe.msg}
        </Callout>
      )}
    </Modal>
  );
}
