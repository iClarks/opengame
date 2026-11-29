import { explainModelError, runAgentTurn } from './agent.mjs';
import {
  maskKey, memoryModelRepository, normalizeProfile, openModelRepository, profileSummary,
} from './models.mjs';
import { providers } from './model-proxy.mjs';

const providerOrder = ['openai', 'anthropic', 'gemini', 'openrouter', 'deepseek', 'custom'];

const profileSelect = document.querySelector('#model-profile');
const manageButton = document.querySelector('#model-manage');
const editorForm = document.querySelector('#model-editor');
const providerSelect = document.querySelector('#model-provider');
const nameInput = document.querySelector('#model-name');
const modelInput = document.querySelector('#model-id');
const baseField = document.querySelector('#model-base-field');
const baseInput = document.querySelector('#model-base');
const keyInput = document.querySelector('#model-key');
const keyNote = document.querySelector('#model-key-note');
  const saveButton = editorForm.querySelector('[type="submit"]');
  const deleteButton = document.querySelector('#model-delete');
const formError = document.querySelector('#model-form-error');
const log = document.querySelector('#agent-log');
const chatForm = document.querySelector('#agent-form');
const chatInput = document.querySelector('#agent-input');
const sendButton = document.querySelector('#agent-send');
const stopButton = document.querySelector('#agent-stop');

export function mountAssistant({ getDraft, commitDraft, applyDraft, setBusy }) {
  let repo = memoryModelRepository();
  let usingMemory = false;
  let ready = false;
  let editingId = '';
  let suggestedModel = providers.openai.defaultModel;
  let running = null;
  let history = [];

  for (const id of providerOrder) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = providers[id].label;
    providerSelect.append(option);
  }

  function setFormError(text) {
    formError.hidden = !text;
    formError.textContent = text || '';
  }

  function showBaseField() {
    const custom = providerSelect.value === 'custom';
    baseField.hidden = !custom;
    if (!custom) baseInput.value = '';
  }

  function welcome() {
    log.replaceChildren();
    const note = document.createElement('p');
    note.className = 'studio-welcome';
    note.textContent = usingMemory
      ? '这台浏览器保存不了模型配置。刷新后需要重新填写。密钥仍然只留在这个页面里。'
      : '选一个模型，然后说明想怎么改。密钥只留在这台浏览器。';
    log.append(note);
  }

  function bubble(kind, text) {
    log.querySelector('.studio-welcome')?.remove();
    const item = document.createElement('p');
    item.className = `studio-bubble studio-bubble--${kind}`;
    item.textContent = text;
    log.append(item);
    log.scrollTop = log.scrollHeight;
    return item;
  }

  function toolNote(name, output) {
    log.querySelector('.studio-welcome')?.remove();
    const path = String(output?.path || '').replace(/[\r\n]/g, ' ').slice(0, 120);
    let text = '完成了一步';
    if (output?.error === 'missing-file') text = path ? `没有这个文件：${path}` : '没有这个文件';
    else if (output?.error === 'binary-file') text = path ? `这是二进制文件：${path}` : '这是二进制文件';
    else if (output?.error === 'unsafe-path') text = '这个路径不能用';
    else if (output?.error) text = '这一步没有完成';
    else if (name === 'list_files') text = '查看了文件列表';
    else if (name === 'read_file') text = `读了 ${path}`;
    else if (name === 'write_file') text = `写入了 ${path}`;
    const item = document.createElement('p');
    item.className = 'studio-tool';
    item.textContent = text;
    log.append(item);
    log.scrollTop = log.scrollHeight;
  }

  function fillNewProfile() {
    editingId = '';
    editorForm.reset();
    providerSelect.value = 'openai';
    suggestedModel = providers.openai.defaultModel;
    modelInput.value = suggestedModel;
    keyInput.value = '';
    keyInput.placeholder = '';
    keyNote.textContent = '密钥只保存在这台浏览器，不会记到网站上。';
    deleteButton.hidden = true;
    deleteButton.dataset.confirm = '';
    deleteButton.textContent = '删除';
    showBaseField();
    setFormError('');
  }

  function fillProfile(profile) {
    editingId = profile.id;
    nameInput.value = profile.name;
    providerSelect.value = profile.provider;
    modelInput.value = profile.model;
    suggestedModel = providers[profile.provider].defaultModel;
    baseInput.value = profile.baseUrl || '';
    keyInput.value = '';
    const summary = profileSummary(profile);
    keyInput.placeholder = summary.keyMask;
    keyNote.textContent = `已保存（${summary.keyMask}）。留空表示继续用这把密钥。`;
    deleteButton.hidden = false;
    deleteButton.dataset.confirm = '';
    deleteButton.textContent = '删除';
    showBaseField();
    setFormError('');
  }

  async function refreshProfiles(selectId = '') {
    const profiles = await repo.list();
    const active = selectId || await repo.getActive();
    profileSelect.replaceChildren();
    if (!profiles.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '还没有模型';
      profileSelect.append(option);
      profileSelect.value = '';
      return profiles;
    }
    for (const profile of profiles) {
      const option = document.createElement('option');
      const summary = profileSummary(profile);
      option.value = profile.id;
      option.textContent = `${summary.name} · ${providers[summary.provider].label} · ${summary.model}`;
      profileSelect.append(option);
    }
    const chosen = profiles.some(profile => profile.id === active) ? active : profiles[0].id;
    profileSelect.value = chosen;
    if (chosen !== active) await repo.setActive(chosen);
    return profiles;
  }

  async function openEditor() {
    const active = await repo.get(profileSelect.value);
    if (active) fillProfile(active);
    else fillNewProfile();
  }

  manageButton.addEventListener('click', () => {
    const open = editorForm.hidden;
    editorForm.hidden = !open;
    manageButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    manageButton.textContent = open ? '收起' : '管理模型';
    if (open) void openEditor();
  });

  providerSelect.addEventListener('change', () => {
    const next = providers[providerSelect.value];
    if (!modelInput.value || modelInput.value === suggestedModel) modelInput.value = next.defaultModel;
    suggestedModel = next.defaultModel;
    showBaseField();
  });

  profileSelect.addEventListener('change', () => {
    void repo.setActive(profileSelect.value);
    if (!editorForm.hidden && profileSelect.value) {
      void repo.get(profileSelect.value).then(profile => { if (profile) fillProfile(profile); });
    }
  });

  editorForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!ready) return;
    setFormError('');
    void (async () => {
      try {
        const existing = editingId ? await repo.get(editingId) : null;
        const profile = normalizeProfile({
          id: existing?.id,
          name: nameInput.value,
          provider: providerSelect.value,
          model: modelInput.value,
          baseUrl: baseInput.value,
          apiKey: keyInput.value || existing?.apiKey || '',
          createdAt: existing?.createdAt,
        });
        await repo.put(profile);
        await repo.setActive(profile.id);
        keyInput.value = '';
        await refreshProfiles(profile.id);
        fillProfile(profile);
        keyNote.textContent = `已保存在这台浏览器（${maskKey(profile.apiKey)}）。`;
      } catch (error) {
        setFormError(explainModelError(error) || '没能保存这个模型。');
      }
    })();
  });

  document.querySelector('#model-new').addEventListener('click', () => {
    fillNewProfile();
    nameInput.focus();
  });

  deleteButton.addEventListener('click', () => {
    if (!editingId) return;
    if (deleteButton.dataset.confirm !== 'yes') {
      deleteButton.dataset.confirm = 'yes';
      deleteButton.textContent = '确认删除';
      return;
    }
    const id = editingId;
    void (async () => {
      await repo.remove(id);
      if (await repo.getActive() === id) await repo.setActive('');
      await refreshProfiles();
      const active = await repo.get(profileSelect.value);
      if (active) fillProfile(active);
      else fillNewProfile();
    })();
  });

  function setReady(value) {
    ready = value;
    if (!running) {
      sendButton.disabled = !value;
      saveButton.disabled = !value;
    }
  }

  function setRunning(controller) {
    running = controller;
    const busy = Boolean(controller);
    sendButton.disabled = busy || !ready;
    saveButton.disabled = busy || !ready;
    chatInput.disabled = busy;
    stopButton.hidden = !busy;
    manageButton.disabled = busy;
    profileSelect.disabled = busy;
    setBusy?.(busy);
  }

  chatInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      chatForm.requestSubmit();
    }
  });

  stopButton.addEventListener('click', () => running?.abort());

  chatForm.addEventListener('submit', event => {
    event.preventDefault();
    if (running || !ready) return;
    const content = chatInput.value.trim();
    if (!content) return;
    void (async () => {
      commitDraft?.();
      const draft = getDraft?.();
      const profile = await repo.get(await repo.getActive());
      if (!draft) {
        bubble('assistant', '先打开一份草稿。');
        return;
      }
      if (!profile) {
        editorForm.hidden = false;
        manageButton.setAttribute('aria-expanded', 'true');
        manageButton.textContent = '收起';
        fillNewProfile();
        bubble('assistant', '先在上面保存一个模型。密钥只留在这台浏览器。');
        return;
      }
      chatInput.value = '';
      bubble('user', content);
      history.push({ role: 'user', content });
      const controller = new AbortController();
      setRunning(controller);
      let bubbleRound = -1;
      let currentBubble = null;
      try {
        const result = await runAgentTurn({
          draft,
          history,
          profile,
          signal: controller.signal,
          onText({ round, text }) {
            if (!text) return;
            if (bubbleRound !== round || !currentBubble) {
              currentBubble = bubble('assistant', text);
              bubbleRound = round;
            } else {
              currentBubble.textContent = text;
              log.scrollTop = log.scrollHeight;
            }
          },
          onTool({ name, output }) { toolNote(name, output); },
          onDraft: applyDraft,
        });
        history = result.history;
        if (result.truncated) bubble('assistant', '这轮先停在这里。可以让它继续。');
        else if (!result.history.at(-1)?.content && !result.writes.length) bubble('assistant', '模型没有给出修改。');
      } catch (error) {
        if (error?.code !== 'aborted' && error?.name !== 'AbortError') {
          bubble('assistant', explainModelError(error, profile.apiKey) || '模型没有完成这次修改。');
        }
      } finally {
        setRunning(null);
        chatInput.focus();
      }
    })();
  });

  welcome();
  fillNewProfile();
  setReady(false);
  keyNote.textContent = '正在打开这台浏览器里的模型配置…';
  void openModelRepository().then(opened => {
    repo = opened;
  }).catch(() => {
    usingMemory = true;
    repo = memoryModelRepository();
    welcome();
  }).then(async () => {
    await refreshProfiles();
    if (!editorForm.hidden) await openEditor();
    else if (!profileSelect.value) keyNote.textContent = '密钥只保存在这台浏览器，不会记到网站上。';
    setReady(true);
  });
}
