const API_BASE = window.ERR2TEXT_API_BASE || "/api/v1";
const POLL_INTERVAL_MS = 30_000;
const STOP_POLL_STATUSES = new Set(["WAITING_FOR_PARTICIPANTS", "IN_REVIEW", "FINISHED", "CANCELLED"]);
const PROCESSING_STATUSES = new Set(["DOWNLOADING", "DIARIZING", "MATERIALIZING_AUTOMATIC_DRAFT", "WAITING_FOR_RESULT"]);
const ORDS_PROCESSING_STATUSES = new Set(["QUEUED", "CLAIMED", "RUNNING", "UNKNOWN"]);

const state = {
  user: null,
  csrfToken: null,
  resolved: null,
  pollTimer: null,
  historyTimer: null,
  historyJobs: [],
  queueStatus: null,
  openHistoryArtifacts: new Set(),
  staleHistoryJobIds: new Set(),
  translations: null,
  participantReview: null,
  participantPlayers: new Map(),
  review: null,
  transcriptViewer: null,
  approvedAsrMedia: new Set(),
  pendingAsrMediaIndex: null,
};

const $ = (selector) => document.querySelector(selector);

async function loadTranslations() {
  const response = await fetch("./assets/i18n/et.json?v=9");
  if (!response.ok) throw new Error("Translations could not be loaded");
  state.translations = await response.json();
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = translate(element.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
    element.placeholder = translate(element.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((element) => {
    element.setAttribute("aria-label", translate(element.dataset.i18nAriaLabel));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((element) => {
    element.title = translate(element.dataset.i18nTitle);
  });
}

function translate(key) {
  return state.translations?.[key] || key;
}

function userError(error) {
  return state.translations?.[`errors.${error.code}`] || error.message;
}

function showErrorOverlay(message) {
  $("#errorViewerMessage").textContent = message;
  $("#errorViewer").showModal();
}

function setMessage(selector, message, isError = false) {
  const element = $(selector);
  element.textContent = message || "";
  element.classList.toggle("error", Boolean(message && isError));
}

function setResolveLocked(locked) {
  $("#sourceUrl").disabled = locked;
  $("#clearUrlButton").disabled = locked;
  $("#resolveButton").disabled = locked;
}

function resetResolveFlow() {
  state.resolved = null;
  state.approvedAsrMedia.clear();
  state.pendingAsrMediaIndex = null;
  $("#sourceUrl").value = "";
  $("#metadataCard").classList.add("hidden");
  $("#mediaCard").classList.add("hidden");
  $("#mediaChoices").replaceChildren();
  setMessage("#resolveMessage", "");
  setMessage("#jobMessage", "");
  setResolveLocked(false);
  $("#sourceUrl").focus();
}

function redirectToLogin() {
  stopPolling();
  if (state.historyTimer) window.clearTimeout(state.historyTimer);
  state.historyTimer = null;
  state.user = null;
  state.csrfToken = null;
  $("#appShell").classList.add("hidden");
  window.location.replace("/");
}

async function request(path, options = {}) {
  let response;
  try {
    const method = String(options.method || "GET").toUpperCase();
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && state.csrfToken) {
      headers["X-CSRF-Token"] = state.csrfToken;
    }
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      credentials: "same-origin",
      headers,
    });
  } catch (_) {
    throw new Error(translate("errors.connection"));
  }
  let payload = null;
  try { payload = await response.json(); } catch (_) { /* empty response */ }
  if (response.status === 401) {
    redirectToLogin();
    // Navigation replaces the document. Keep the caller suspended meanwhile,
    // so its catch handler cannot paint an error over the login redirect.
    return new Promise(() => {});
  }
  if (!response.ok) {
    const detail = payload?.detail;
    const message = typeof detail === "string" ? detail : detail?.message || translate("errors.request");
    const error = new Error(message);
    error.code = detail?.error;
    throw error;
  }
  return payload;
}

function isAdmin() {
  return state.user?.role === "ADMIN";
}

function formatLocalDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part) => String(part).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function formatLocalDateOnly(value) {
  if (!value) return "-";
  if (/^\d{8}$/.test(String(value))) {
    const text = String(value);
    return `${text.slice(6, 8)}.${text.slice(4, 6)}.${text.slice(0, 4)}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part) => String(part).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function renderMetadata(data) {
  $("#metadataTitle").textContent = data.title || "-";
  $("#metadataPublished").textContent = formatLocalDateOnly(data.published_date);
  $("#metadataDescription").textContent = data.description || "-";
  $("#metadataCard").classList.remove("hidden");
}

function renderMediaChoices(items) {
  const container = $("#mediaChoices");
  container.replaceChildren();
  items.forEach((item, index) => {
    const label = document.createElement("label");
    label.className = "media-choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "media";
    radio.value = String(index);
    radio.checked = index === 0;
    const body = document.createElement("div");
    const title = document.createElement("div");
    title.className = "media-choice-title";
    title.textContent = item.title || translate("media.untitled");
    const meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = [item.media_type, item.duration_seconds ? `${item.duration_seconds}s` : null]
      .filter(Boolean).join(" · ");
    const assets = document.createElement("div");
    assets.className = "asset-list";
    (item.assets || []).forEach((asset) => {
      const badge = document.createElement("span");
      badge.className = "asset-badge";
      badge.textContent = asset.asset_type;
      assets.appendChild(badge);
    });
    if (item.transcription_mode === "ASR") {
      const badge = document.createElement("span");
      badge.className = "asset-badge";
      badge.textContent = translate("media.asr_required");
      assets.appendChild(badge);
    }
    body.append(title, meta, assets);
    label.append(radio, body);
    container.appendChild(label);
  });
  $("#mediaCard").classList.remove("hidden");
}

function requestAsrApproval(index) {
  state.pendingAsrMediaIndex = index;
  $("#missingVttConfirm").showModal();
}

function approveAsrMedia() {
  if (state.pendingAsrMediaIndex !== null) {
    state.approvedAsrMedia.add(state.pendingAsrMediaIndex);
  }
  state.pendingAsrMediaIndex = null;
  $("#missingVttConfirm").close();
  setMessage("#jobMessage", translate("missing_vtt.selected"));
}

function cancelAsrMedia() {
  state.pendingAsrMediaIndex = null;
  $("#missingVttConfirm").close();
  resetResolveFlow();
}

function statusLabel(status) {
  return translate(`status.${status}`) || status;
}

function displayStatus(job) {
  const automaticProcessStatuses = new Set([
    "DOWNLOADING", "DIARIZING", "MATERIALIZING_AUTOMATIC_DRAFT", "WAITING_FOR_RESULT",
  ]);
  return job.background_operation && automaticProcessStatuses.has(job.status)
    ? job.background_operation.status
    : job.status;
}

function renderStatusBadge(element, job) {
  const status = displayStatus(job);
  // ORDS-operation rows use TTÜ's exact display convention: type + authority state.
  const automaticProcessStatuses = new Set([
    "DOWNLOADING", "DIARIZING", "MATERIALIZING_AUTOMATIC_DRAFT", "WAITING_FOR_RESULT",
  ]);
  element.textContent = job.background_operation && automaticProcessStatuses.has(job.status)
    ? `${job.background_operation.operation_type}: ${status}`
    : statusLabel(status);
  element.classList.toggle("is-success", status === "FINISHED" || status === "SUCCEEDED");
  element.classList.toggle("is-pending", ["WAITING_FOR_PARTICIPANTS", "IN_REVIEW", "HELD"].includes(status));
  element.classList.toggle("is-error", ["CANCELLED", "FAILED", "INTERRUPTED", "REMOVED", "REGISTRATION_ERROR"].includes(status));
  element.classList.toggle("is-processing", PROCESSING_STATUSES.has(status) || ORDS_PROCESSING_STATUSES.has(status));
}

function runResultLabel(status) {
  return status ? (translate(`run.${status}`) || status) : "";
}

function destroyParticipantPlayers() {
  for (const player of state.participantPlayers.values()) {
    player.destroy?.();
  }
  state.participantPlayers.clear();
}

function suppressVideoSubtitles(video) {
  const disableTracks = () => {
    for (const track of video.textTracks || []) track.mode = "disabled";
  };
  disableTracks();
  video.addEventListener("loadedmetadata", disableTracks);
  video.textTracks?.addEventListener?.("addtrack", disableTracks);
  return () => {
    video.removeEventListener("loadedmetadata", disableTracks);
    video.textTracks?.removeEventListener?.("addtrack", disableTracks);
  };
}

function participantVideo(video, message, url) {
  const stopSuppressingSubtitles = suppressVideoSubtitles(video);
  if (window.Hls?.isSupported()) {
    const hls = new window.Hls({ enableWorker: true, renderTextTracksNatively: false });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      hls.subtitleDisplay = false;
      hls.subtitleTrack = -1;
    });
    hls.on(window.Hls.Events.ERROR, (_event, data) => {
      if (data?.fatal) message.textContent = translate("participants.player_error");
    });
    return { destroy: () => { stopSuppressingSubtitles(); hls.destroy(); video.pause(); } };
  }
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    const onError = () => { message.textContent = translate("participants.player_error"); };
    video.addEventListener("error", onError);
    return {
      destroy: () => {
        stopSuppressingSubtitles();
        video.removeEventListener("error", onError);
        video.pause();
        video.removeAttribute("src");
        video.load();
      },
    };
  }
  stopSuppressingSubtitles();
  message.textContent = translate("participants.player_unsupported");
  return { destroy: () => {} };
}

function playParticipantSample(video, sample) {
  const previous = video.__sampleEndHandler;
  if (previous) video.removeEventListener("timeupdate", previous);
  if (video.__sampleSeekHandler) {
    video.removeEventListener("loadedmetadata", video.__sampleSeekHandler);
    video.__sampleSeekHandler = null;
  }
  const seek = () => {
    video.__sampleSeekHandler = null;
    video.currentTime = Number(sample.start_second);
    video.play().catch(() => {});
  };
  if (video.readyState >= 1) seek();
  else {
    video.__sampleSeekHandler = seek;
    video.addEventListener("loadedmetadata", seek, { once: true });
  }
  const stopAtEnd = () => {
    if (video.currentTime >= Number(sample.end_second)) {
      video.pause();
      video.removeEventListener("timeupdate", stopAtEnd);
      video.__sampleEndHandler = null;
    }
  };
  video.__sampleEndHandler = stopAtEnd;
  video.addEventListener("timeupdate", stopAtEnd);
}

function participantMapping(card) {
  const input = card.querySelector(".participant-input");
  const unknown = isUnknownParticipantInput(input);
  const value = normalizeParticipantName(input.value);
  const partyInput = card.querySelector(".participant-party");
  const mappingStatus = unknown ? "UNKNOWN" : value ? "CONFIRMED" : "UNCONFIRMED";
  return {
    speaker_label: card.dataset.speakerLabel,
    participant_id: value && !unknown ? Number(input.dataset.participantId || 0) || null : null,
    role: mappingStatus === "CONFIRMED" ? card.querySelector(".participant-role").value.trim() || null : null,
    participant_name: value,
    organisation: mappingStatus === "CONFIRMED" ? card.querySelector(".participant-organisation").value.trim() || null : null,
    occupation: mappingStatus === "CONFIRMED" ? card.querySelector(".participant-occupation").value.trim() || null : null,
    party_id: mappingStatus === "CONFIRMED" && partyInput.value.trim() ? Number(partyInput.dataset.partyId || 0) || null : null,
    party_name: mappingStatus === "CONFIRMED" ? partyInput.value.trim() || null : null,
    is_politician: mappingStatus === "CONFIRMED" ? (card.querySelector(".participant-politician").checked ? "JAH" : "EI") : null,
    political_alignment: mappingStatus === "CONFIRMED" ? card.querySelector(".participant-alignment").value || null : null,
    description: mappingStatus === "CONFIRMED" ? card.querySelector(".participant-description")?.value.trim() || null : null,
    save_as_default: false,
    mapping_status: mappingStatus,
  };
}

const PARTICIPANT_DEFAULT_FIELDS = [
  "organisation",
  "occupation",
  "role",
  "party_id",
  "is_politician",
  "political_alignment",
];

function participantDefaultValues(mapping) {
  return Object.fromEntries(PARTICIPANT_DEFAULT_FIELDS.map((field) => [field, mapping[field] ?? null]));
}

function participantProfileChangedSinceOpen(card, mapping) {
  let initial;
  try {
    initial = JSON.parse(card.dataset.initialParticipantDefaults || "{}");
  } catch (_) {
    initial = {};
  }
  return PARTICIPANT_DEFAULT_FIELDS.some((field) => String(mapping[field] ?? "") !== String(initial[field] ?? ""));
}

function isUnknownParticipantInput(input) {
  return input.value.trim().toLocaleLowerCase() === translate("participants.unknown").toLocaleLowerCase();
}

function normalizeParticipantName(value) {
  return String(value || "").trim().split(/\s+/).filter(Boolean).map((word) => {
    const letters = Array.from(word.toLocaleLowerCase("et-EE"));
    return letters.length ? letters[0].toLocaleUpperCase("et-EE") + letters.slice(1).join("") : "";
  }).join(" ");
}

function addParticipantOption(list, participant) {
  const existing = [...list.options].find((option) => option.dataset.participantId === String(participant.id));
  if (existing) return;
  const option = document.createElement("option");
  option.value = participant.name;
  option.dataset.participantId = String(participant.id);
  option.textContent = participant.name;
  list.appendChild(option);
}

function addParticipantToAllLists(participant) {
  document.querySelectorAll(".participant-options").forEach((list) => addParticipantOption(list, participant));
}

function addPartyOption(list, party) {
  const existing = [...list.options].find((option) => option.dataset.partyId === String(party.id));
  if (existing) return;
  const option = document.createElement("option");
  option.value = party.name;
  option.dataset.partyId = String(party.id);
  option.textContent = party.name;
  list.appendChild(option);
}

function addPartyToAllLists(party) {
  document.querySelectorAll(".party-options").forEach((list) => addPartyOption(list, party));
}

function participantByInput(input) {
  const participantId = Number(input.dataset.participantId || 0);
  if (participantId) {
    return state.participantReview?.participants.find((participant) => participant.id === participantId) || null;
  }
  const name = input.value.trim().toLocaleLowerCase();
  return state.participantReview?.participants.find((participant) => participant.name.trim().toLocaleLowerCase() === name) || null;
}

function cacheParticipants(participants) {
  if (!state.participantReview) return;
  participants.forEach((participant) => {
    const index = state.participantReview.participants.findIndex((item) => item.id === participant.id);
    if (index === -1) state.participantReview.participants.push(participant);
    else state.participantReview.participants[index] = participant;
  });
}

async function searchParticipants(input, list) {
  const query = input.value.trim();
  if (!query || isUnknownParticipantInput(input)) return;
  const matches = await request(`/participants?query=${encodeURIComponent(query)}&limit=20`);
  if (input.value.trim() !== query) return;
  cacheParticipants(matches);
  [...list.options].forEach((option) => {
    if (option.dataset.participantId) option.remove();
  });
  matches.forEach((participant) => addParticipantOption(list, participant));
  const match = participantByInput(input);
  if (match) input.dataset.participantId = String(match.id);
  updateParticipantDetails(input.closest(".speaker-review-card"));
}

function partyByInput(input) {
  const name = input.value.trim().toLocaleLowerCase();
  return state.participantReview?.parties.find((party) => party.name.trim().toLocaleLowerCase() === name) || null;
}

function fillParticipantProfile(card, participant) {
  card.querySelector(".participant-description").value = participant?.description || "";
  card.querySelector(".participant-organisation").value = participant?.organisation || "";
  card.querySelector(".participant-occupation").value = participant?.occupation || "";
  card.querySelector(".participant-role").value = participant?.role || "";
  const partyInput = card.querySelector(".participant-party");
  partyInput.value = participant?.party_name || "";
  partyInput.dataset.partyId = participant?.party_id == null ? "" : String(participant.party_id);
  const politician = card.querySelector(".participant-politician");
  politician.checked = participant?.is_politician === "JAH";
  card.querySelector(".participant-politician-state").textContent = translate(
    politician.checked ? "participants.politician_yes" : "participants.politician_no",
  );
  card.querySelector(".participant-alignment").value = participant?.political_alignment || "NONE";
}

function confirmParticipantDefaults(name) {
  const dialog = $("#participantDefaultsConfirm");
  const participantDialog = $("#participantReviewViewer");
  const defaultButton = $("#participantDefaultsConfirmDefault");
  const snapshotButton = $("#participantDefaultsConfirmSnapshot");
  $("#participantDefaultsConfirmMessage").textContent = translate("participants.save_default_confirm").replace("{name}", name);
  participantDialog.inert = true;
  dialog.showModal();
  return new Promise((resolve) => {
    const finish = (saveAsDefault) => {
      defaultButton.removeEventListener("click", saveDefault);
      snapshotButton.removeEventListener("click", saveSnapshot);
      dialog.close();
      participantDialog.inert = false;
      $("#participantReviewSave").focus();
      resolve(saveAsDefault);
    };
    const saveDefault = () => finish(true);
    const saveSnapshot = () => finish(false);
    defaultButton.addEventListener("click", saveDefault);
    snapshotButton.addEventListener("click", saveSnapshot);
  });
}

function updateParticipantDetails(card, loadDefaults = true) {
  const input = card.querySelector(".participant-input");
  const unknown = isUnknownParticipantInput(input);
  const participant = !unknown ? participantByInput(input) : null;
  const profileFields = card.querySelector(".participant-profile-details");
  profileFields.classList.toggle("hidden", unknown || !input.value.trim());
  if (participant) {
    if (loadDefaults) fillParticipantProfile(card, participant);
  } else if (!unknown && input.value.trim() && loadDefaults) {
    fillParticipantProfile(card, null);
  }
}

function renderParticipantReview(data, participants) {
  const container = $("#participantReviewContent");
  container.replaceChildren();
  destroyParticipantPlayers();
  data.speakers.forEach((speaker) => {
    const card = document.createElement("article");
    card.className = "speaker-review-card";
    card.dataset.speakerLabel = speaker.speaker_label;
    const heading = document.createElement("div");
    heading.className = "speaker-review-heading";
    const title = document.createElement("h3");
    title.textContent = speaker.speaker_label;
    heading.appendChild(title);
    const mapping = document.createElement("div");
    mapping.className = "speaker-mapping-fields";
    const selectLabel = document.createElement("label");
    selectLabel.textContent = translate("participants.person");
    const input = document.createElement("input");
    input.className = "participant-input";
    input.type = "text";
    input.maxLength = 500;
    input.placeholder = translate("participants.search_placeholder");
    const list = document.createElement("datalist");
    list.id = `participant-options-${speaker.speaker_label}`;
    list.className = "participant-options";
    const unknownOption = document.createElement("option");
    unknownOption.value = translate("participants.unknown");
    list.appendChild(unknownOption);
    if (speaker.participant_id != null) {
      const participant = participants.find((item) => item.id === speaker.participant_id);
      addParticipantOption(list, participant || {
        id: speaker.participant_id,
        name: speaker.participant_name || `#${speaker.participant_id}`,
      });
    }
    input.setAttribute("list", list.id);
    input.value = speaker.mapping_status === "UNKNOWN" ? translate("participants.unknown") : (speaker.participant_name || "");
    if (speaker.participant_id != null) input.dataset.participantId = String(speaker.participant_id);
    const inputRow = document.createElement("div");
    inputRow.className = "participant-input-row";
    const clearInput = document.createElement("button");
    clearInput.type = "button";
    clearInput.className = "participant-clear-input";
    clearInput.textContent = "×";
    clearInput.title = translate("participants.clear_name");
    clearInput.setAttribute("aria-label", translate("participants.clear_name"));
    clearInput.addEventListener("click", () => {
      input.value = "";
      input.dataset.participantId = "";
      input.dispatchEvent(new Event("input"));
      input.focus();
    });
    let participantSearchTimer = null;
    input.addEventListener("input", () => {
      const match = [...list.options].find((option) => option.value.trim().toLocaleLowerCase() === input.value.trim().toLocaleLowerCase());
      input.dataset.participantId = match?.dataset.participantId || "";
      if (match && !match.dataset.participantId) input.value = match.value;
      updateParticipantDetails(card);
      if (match?.dataset.participantId || isUnknownParticipantInput(input)) return;
      clearTimeout(participantSearchTimer);
      participantSearchTimer = setTimeout(() => {
        searchParticipants(input, list).catch(() => {});
      }, 250);
    });
    input.addEventListener("blur", () => {
      input.value = normalizeParticipantName(input.value);
      input.dispatchEvent(new Event("input"));
    });
    inputRow.append(input, clearInput);
    selectLabel.append(inputRow, list);
    const profileDetails = document.createElement("div");
    profileDetails.className = "participant-profile-details hidden";
    const profileDescriptionLabel = document.createElement("label");
    profileDescriptionLabel.textContent = translate("participants.description");
    const profileDescription = document.createElement("textarea");
    profileDescription.className = "participant-description";
    profileDescription.maxLength = 4000;
    profileDescription.rows = 2;
    profileDescriptionLabel.appendChild(profileDescription);
    const makeTextField = (field, labelKey, maxLength) => {
      const label = document.createElement("label");
      label.textContent = translate(labelKey);
      const detail = document.createElement("input");
      detail.className = `participant-${field}`;
      detail.type = "text";
      detail.maxLength = maxLength;
      label.appendChild(detail);
      return label;
    };
    const organisationLabel = makeTextField("organisation", "participants.organisation", 500);
    const occupationLabel = makeTextField("occupation", "participants.occupation", 500);
    const roleLabel = makeTextField("role", "participants.role", 120);
    const partyLabel = document.createElement("label");
    partyLabel.textContent = translate("participants.party");
    const partyInput = document.createElement("input");
    partyInput.className = "participant-party";
    partyInput.type = "text";
    partyInput.maxLength = 500;
    partyInput.placeholder = translate("participants.party_placeholder");
    const partyList = document.createElement("datalist");
    partyList.id = `party-options-${speaker.speaker_label}`;
    partyList.className = "party-options";
    state.participantReview?.parties?.forEach((party) => addPartyOption(partyList, party));
    partyInput.setAttribute("list", partyList.id);
    partyInput.addEventListener("input", () => {
      const party = partyByInput(partyInput);
      partyInput.dataset.partyId = party ? String(party.id) : "";
    });
    partyLabel.append(partyInput, partyList);
    const politicianField = document.createElement("div");
    politicianField.className = "participant-politician-field";
    const politicianTitle = document.createElement("span");
    politicianTitle.className = "participant-field-label";
    politicianTitle.textContent = translate("participants.is_politician");
    const politicianLabel = document.createElement("label");
    politicianLabel.className = "participant-switch";
    const politician = document.createElement("input");
    politician.type = "checkbox";
    politician.setAttribute("role", "switch");
    politician.className = "participant-politician";
    const politicianSlider = document.createElement("span");
    politicianSlider.className = "participant-switch-slider";
    politicianSlider.setAttribute("aria-hidden", "true");
    const politicianState = document.createElement("span");
    politicianState.className = "participant-politician-state";
    politician.addEventListener("change", () => {
      politicianState.textContent = translate(
        politician.checked ? "participants.politician_yes" : "participants.politician_no",
      );
    });
    politicianLabel.append(politician, politicianSlider, politicianState);
    politicianField.append(politicianTitle, politicianLabel);
    const alignmentLabel = document.createElement("label");
    alignmentLabel.textContent = translate("participants.political_alignment");
    const alignment = document.createElement("select");
    alignment.className = "participant-alignment";
    [["NONE", "participants.alignment_none"], ["KOALITSIOON", "participants.alignment_coalition"], ["OPOSITSIOON", "participants.alignment_opposition"]].forEach(([value, key]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = translate(key);
      alignment.appendChild(option);
    });
    alignmentLabel.appendChild(alignment);
    profileDetails.append(profileDescriptionLabel, organisationLabel, occupationLabel, roleLabel, partyLabel, politicianField, alignmentLabel);
    mapping.append(selectLabel, profileDetails);
    const samples = document.createElement("div");
    samples.className = "speaker-samples";
    const video = document.createElement("video");
    video.className = "speaker-sample-video";
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    samples.appendChild(video);
    const playerMessage = document.createElement("p");
    playerMessage.className = "speaker-player-message";
    playerMessage.setAttribute("role", "status");
    samples.appendChild(playerMessage);
    const sampleButtons = document.createElement("div");
    sampleButtons.className = "speaker-sample-buttons";
    speaker.samples.forEach((sample, index) => {
      const sampleCard = document.createElement("div");
      sampleCard.className = "speaker-sample";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary-button sample-button";
      button.textContent = `${translate("participants.sample")} ${index + 1} · ${formatSeconds(sample.start_second)}–${formatSeconds(sample.end_second)}`;
      button.addEventListener("click", () => playParticipantSample(video, sample));
      const text = document.createElement("p");
      text.className = "speaker-sample-text";
      text.textContent = sample.text;
      sampleCard.append(button, text);
      sampleButtons.appendChild(sampleCard);
    });
    samples.appendChild(sampleButtons);
    card.append(heading, mapping, samples);
    container.appendChild(card);
    fillParticipantProfile(card, speaker);
    const currentParticipant = participantByInput(input);
    if (currentParticipant) card.querySelector(".participant-description").value = currentParticipant.description || "";
    updateParticipantDetails(card, false);
    card.dataset.initialParticipantDefaults = JSON.stringify(participantDefaultValues(participantMapping(card)));
    state.participantPlayers.set(speaker.speaker_label, participantVideo(video, playerMessage, data.media.url));
  });
}

function formatSeconds(value) {
  const seconds = Math.max(0, Number(value) || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const clock = `${String(minutes).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  return hours ? `${String(hours).padStart(2, "0")}:${clock}` : clock;
}

function formatTranscriptTimestamp(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function transcriptProgressKey(jobId) {
  return `err2text:video-progress:${jobId}`;
}

function destroyTranscriptPlayer() {
  const viewer = state.transcriptViewer;
  if (!viewer) return;
  saveTranscriptProgress();
  viewer.player?.destroy?.();
  viewer.player = null;
}

function saveTranscriptProgress() {
  const viewer = state.transcriptViewer;
  const video = $("#transcriptVideo");
  if (!viewer || !Number.isFinite(video.currentTime) || video.currentTime <= 0) return;
  localStorage.setItem(transcriptProgressKey(viewer.jobId), String(video.currentTime));
  viewer.lastProgressSavedAt = video.currentTime;
}

function setTranscriptFollowing(following) {
  if (!state.transcriptViewer) return;
  state.transcriptViewer.following = following;
  $("#followTranscript").disabled = following;
}

function currentTranscriptSegment(seconds) {
  const segments = state.transcriptViewer?.segments || [];
  return segments.find((segment) => seconds >= segment.start_second && seconds < segment.end_second)
    || segments.find((segment) => seconds < segment.end_second)
    || segments[segments.length - 1]
    || null;
}

function updateTranscriptSegment(seconds, scroll = false) {
  const viewer = state.transcriptViewer;
  if (!viewer) return;
  const segment = currentTranscriptSegment(seconds);
  if (!segment || viewer.currentSegmentId === segment.id) return;
  viewer.currentSegmentId = segment.id;
  viewer.segmentElements.forEach((element, segmentId) => {
    element.classList.toggle("is-current-segment", segmentId === segment.id);
  });
  if (scroll && viewer.following) {
    viewer.segmentElements.get(segment.id)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function transcriptSeconds(value) {
  const clock = String(value).match(/\d{1,2}:\d{2}:\d{2}/)?.[0];
  if (!clock) return null;
  const parts = clock.split(":").map(Number);
  return parts.length === 3 && parts.every(Number.isFinite)
    ? parts[0] * 3600 + parts[1] * 60 + parts[2]
    : null;
}

function parseTranscriptArtifact(markdown) {
  const entries = [];
  String(markdown).split(/\r?\n\s*\r?\n/).forEach((block) => {
    const value = block.trim();
    const match = value.match(/^\*(\d{1,2}:\d{2}:\d{2})\*\s*(?:\*\*([^*]+)\*\*)?\s*([\s\S]*)$/);
    const notice = value.match(/^\*Ekraaniteade \((\d{1,2}:\d{2}:\d{2})\):\s*([\s\S]*)\*$/);
    const timestamp = match?.[1] || notice?.[1];
    if (timestamp) {
      const startSecond = transcriptSeconds(timestamp);
      if (startSecond !== null) {
        entries.push({
          id: entries.length,
          start_second: startSecond,
          timestamp,
          speaker: match?.[2] || "",
          text: match ? match[3] : `Ekraaniteade: ${notice?.[2] || ""}`,
          is_notice: Boolean(notice),
        });
      }
      return;
    }
    value.split(/\r?\n/).forEach((line) => {
      const automatic = line.match(/^\*\*([^*]+)\*\* \(\*([^*]+)\*\):\s*(.*)$/);
      if (!automatic) return;
      const startSecond = transcriptSeconds(automatic[2]);
      if (startSecond === null) return;
      entries.push({
        id: entries.length,
        start_second: startSecond,
        timestamp: automatic[2],
        speaker: automatic[1],
        text: automatic[3] || "",
      });
    });
  });
  return entries.map((entry, index) => ({ ...entry, end_second: entries[index + 1]?.start_second ?? Number.POSITIVE_INFINITY }));
}

function renderTranscriptArtifact(markdown) {
  const content = $("#transcriptContent");
  content.replaceChildren();
  const viewer = state.transcriptViewer;
  const segments = parseTranscriptArtifact(markdown);
  viewer.segments = segments;
  viewer.segmentElements = new Map();
  viewer.currentSegmentId = null;
  segments.forEach((segment) => {
    const row = document.createElement("div");
    row.className = "transcript-segment";
    const timestamp = document.createElement("button");
    timestamp.type = "button";
    timestamp.className = "transcript-time-link";
    timestamp.textContent = segment.timestamp;
    timestamp.addEventListener("click", () => seekTranscriptVideo(segment.start_second, true));
    const speaker = document.createElement("strong");
    speaker.className = "transcript-speaker";
    speaker.textContent = segment.speaker;
    const text = document.createElement("span");
    text.className = "transcript-text";
    text.textContent = segment.text;
    row.append(timestamp);
    if (segment.speaker) row.append(speaker);
    row.append(text);
    viewer.segmentElements.set(segment.id, row);
    content.appendChild(row);
  });
  updateTranscriptSegment($("#transcriptVideo").currentTime || 0, true);
}

async function loadTranscriptVersion(versionId) {
  const viewer = state.transcriptViewer;
  if (!viewer) return;
  const version = viewer.versions.get(Number(versionId));
  if (!version) return;
  const message = $("#transcriptViewerMessage");
  message.textContent = translate("viewer.loading");
  try {
    const response = await fetch(`${API_BASE}/jobs/${viewer.jobId}/artifacts/${version.artifact_id}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const markdown = await response.text();
    if (state.transcriptViewer !== viewer) return;
    renderTranscriptArtifact(markdown);
    message.textContent = "";
  } catch (error) {
    if (state.transcriptViewer === viewer) message.textContent = error.message;
  }
}

function seekTranscriptVideo(seconds, play) {
  const video = $("#transcriptVideo");
  $("#transcriptVideoContainer").hidden = false;
  const seek = () => {
    video.currentTime = Number(seconds);
    setTranscriptFollowing(true);
    updateTranscriptSegment(video.currentTime, true);
    if (play) video.play().catch(() => {});
  };
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) seek();
  else video.addEventListener("loadedmetadata", seek, { once: true });
}

function loadTranscriptVideo(mediaUrl, progress) {
  const viewer = state.transcriptViewer;
  const video = $("#transcriptVideo");
  viewer.player?.destroy?.();
  viewer.player = participantVideo(video, $("#transcriptViewerMessage"), mediaUrl);
  const restore = () => {
    if (progress > 0 && Number.isFinite(video.duration) && progress < video.duration) video.currentTime = progress;
    updateTranscriptSegment(video.currentTime || 0, true);
  };
  video.addEventListener("loadedmetadata", restore, { once: true });
}

async function showTranscriptViewer(jobId) {
  const dialog = $("#transcriptViewer");
  const select = $("#transcriptVersionSelect");
  const message = $("#transcriptViewerMessage");
  destroyTranscriptPlayer();
  state.transcriptViewer = {
    jobId, segments: [], versions: new Map(), segmentElements: new Map(), following: true,
    currentSegmentId: null, player: null, lastProgressSavedAt: 0,
  };
  select.replaceChildren();
  select.closest(".version-selector")?.classList.toggle("hidden", !isAdmin());
  message.textContent = translate("viewer.loading");
  $("#transcriptContent").replaceChildren();
  $("#transcriptVideoContainer").hidden = false;
  dialog.showModal();
  try {
    const data = await request(`/jobs/${jobId}/transcript-versions`);
    if (state.transcriptViewer?.jobId !== jobId) return;
    data.versions.forEach((version) => {
      state.transcriptViewer.versions.set(Number(version.id), version);
      const option = document.createElement("option");
      option.value = String(version.id);
      const type = translate(`viewer.version_${String(version.version_type).toLowerCase()}`);
      option.textContent = `${type} (${version.version_number})`;
      select.appendChild(option);
    });
    select.value = String(data.default_version_id);
    const progress = Number(localStorage.getItem(transcriptProgressKey(jobId))) || 0;
    loadTranscriptVideo(data.media_url, progress);
    await loadTranscriptVersion(data.default_version_id);
  } catch (error) {
    if (state.transcriptViewer?.jobId === jobId) message.textContent = error.message;
  }
}

async function showParticipantReview(jobId) {
  const dialog = $("#participantReviewViewer");
  const message = $("#participantReviewMessage");
  const content = $("#participantReviewContent");
  state.participantReview = { jobId };
  message.textContent = translate("participants.loading");
  content.replaceChildren();
  dialog.showModal();
  try {
    const [data, parties] = await Promise.all([
      request(`/jobs/${jobId}/participant-review`),
      request("/parties"),
    ]);
    const participantIds = [...new Set(data.speakers
      .map((speaker) => speaker.participant_id)
      .filter((participantId) => participantId != null))];
    const participants = await Promise.all(
      participantIds.map((participantId) => request(`/participants/${participantId}`)),
    );
    state.participantReview.data = data;
    state.participantReview.participants = participants;
    state.participantReview.parties = parties;
    renderParticipantReview(data, participants);
    message.textContent = "";
  } catch (error) {
    message.textContent = error.message;
  }
}

async function saveParticipantReview() {
  if (!state.participantReview) return;
  const saveButton = $("#participantReviewSave");
  saveButton.disabled = true;
  try {
  const cards = [...document.querySelectorAll(".speaker-review-card")];
  const mappings = cards.map(participantMapping);
  for (const mapping of mappings) {
    if (mapping.mapping_status !== "CONFIRMED" || mapping.participant_id) continue;
    if (mapping.party_name && !mapping.party_id) {
      const party = await request("/parties", {
        method: "POST",
        body: JSON.stringify({ name: mapping.party_name }),
      });
      mapping.party_id = party.id;
      state.participantReview.parties.push(party);
      addPartyToAllLists(party);
    }
    const existing = state.participantReview.participants.find((participant) => participant.name.trim().toLocaleLowerCase() === mapping.participant_name.trim().toLocaleLowerCase());
    const participant = existing || await request("/participants", {
      method: "POST",
      body: JSON.stringify({
        name: mapping.participant_name,
        description: mapping.description,
        organisation: mapping.organisation,
        occupation: mapping.occupation,
        role: mapping.role,
        party_id: mapping.party_id,
        is_politician: mapping.is_politician,
        political_alignment: mapping.political_alignment,
      }),
    });
    if (!existing) {
      state.participantReview.participants.push(participant);
      addParticipantToAllLists(participant);
    }
    mapping.participant_id = participant.id;
  }
  for (const [index, mapping] of mappings.entries()) {
    if (mapping.mapping_status !== "CONFIRMED") continue;
    if (mapping.party_name && !mapping.party_id) {
      const party = await request("/parties", {
        method: "POST",
        body: JSON.stringify({ name: mapping.party_name }),
      });
      mapping.party_id = party.id;
      state.participantReview.parties.push(party);
      addPartyToAllLists(party);
    }
    const participant = state.participantReview.participants.find((item) => item.id === mapping.participant_id);
    if (!participant) continue;
    const changed = ["organisation", "occupation", "role", "party_id", "is_politician", "political_alignment"]
      .some((field) => String(mapping[field] ?? "") !== String(participant[field] ?? ""));
    if (changed && participantProfileChangedSinceOpen(cards[index], mapping)) {
      mapping.save_as_default = await confirmParticipantDefaults(participant.name);
    }
  }
  const unresolved = mappings.filter((mapping) => mapping.mapping_status === "UNCONFIRMED");
    const result = await request(`/jobs/${state.participantReview.jobId}/participant-review`, {
      method: "PUT",
      body: JSON.stringify({ mappings, confirm: unresolved.length === 0 }),
    });
    document.querySelectorAll(".speaker-review-card").forEach((card) => {
      card.dataset.initialParticipantDefaults = JSON.stringify(participantDefaultValues(participantMapping(card)));
    });
    $("#participantReviewMessage").textContent = result.unresolved_labels?.length
      ? `${translate("participants.saved_partial")}: ${result.unresolved_labels.join(", ")}`
      : translate("participants.saved");
    if (result.confirmed) {
      destroyParticipantPlayers();
      $("#participantReviewViewer").close();
      await loadHistory();
    }
  } catch (error) {
    $("#participantReviewMessage").textContent = error.message;
  } finally {
    saveButton.disabled = false;
  }
}

function destroyReviewPlayer() {
  const player = state.review?.player;
  player?.destroy?.();
  if (state.review) state.review.player = null;
}

function setupReviewPlayer(url) {
  destroyReviewPlayer();
  const video = $("#reviewVideo");
  const message = $("#reviewPlayerMessage");
  message.textContent = "";
  const stopSuppressingSubtitles = suppressVideoSubtitles(video);
  if (window.Hls?.isSupported()) {
    const hls = new window.Hls({ enableWorker: true, renderTextTracksNatively: false });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      hls.subtitleDisplay = false;
      hls.subtitleTrack = -1;
    });
    hls.on(window.Hls.Events.ERROR, (_event, data) => {
      if (data?.fatal) message.textContent = translate("participants.player_error");
    });
    state.review.player = { destroy: () => { stopSuppressingSubtitles(); hls.destroy(); video.pause(); } };
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    state.review.player = { destroy: () => { stopSuppressingSubtitles(); video.pause(); video.removeAttribute("src"); video.load(); } };
  } else {
    stopSuppressingSubtitles();
    message.textContent = translate("participants.player_unsupported");
  }
}

function reviewStatusLabel(status) {
  return translate(`review.${String(status || "pending").toLowerCase()}`);
}

function reviewSpeakerName(entry) {
  return entry?.participant_name || entry?.speaker_label || translate("review.no_speaker");
}

function reviewSpeakerIntervals(segment) {
  return [...(segment?.speakers || [])].sort((left, right) => (
    Number(left.start_second) - Number(right.start_second) || Number(left.end_second) - Number(right.end_second)
  ));
}

function reviewProposedBoundary(intervals) {
  for (let index = 1; index < intervals.length; index += 1) {
    const previous = intervals[index - 1];
    const current = intervals[index];
    if (previous.transcript_participant_id !== current.transcript_participant_id) {
      const boundary = Math.max(Number(previous.start_second), Math.min(Number(current.start_second), Number(previous.end_second)));
      return boundary;
    }
  }
  return null;
}

function renderReviewIntervals(segment) {
  const intervals = reviewSpeakerIntervals(segment);
  if (!intervals.length) return null;
  const container = document.createElement("div");
  container.className = "review-speaker-intervals";
  const heading = document.createElement("span");
  heading.className = "review-speaker-intervals-title";
  heading.textContent = translate("review.intervals");
  container.appendChild(heading);
  const grouped = new Map();
  intervals.forEach((interval) => {
    const key = interval.transcript_participant_id ?? interval.speaker_label;
    const group = grouped.get(key) || { name: reviewSpeakerName(interval), ranges: [] };
    group.ranges.push(`${formatSeconds(interval.start_second)}–${formatSeconds(interval.end_second)}`);
    grouped.set(key, group);
  });
  grouped.forEach((group) => {
    const badge = document.createElement("span");
    badge.className = "review-speaker-interval";
    badge.textContent = `${group.name} ${group.ranges.join(", ")}`;
    container.appendChild(badge);
  });
  const boundary = reviewProposedBoundary(intervals);
  const proposal = document.createElement("span");
  proposal.className = "review-speaker-boundary";
  proposal.textContent = boundary === null
    ? translate("review.no_boundary")
    : `${translate("review.proposed_boundary")}: ${formatSeconds(boundary)}`;
  container.appendChild(proposal);
  return container;
}

function renderReview() {
  const review = state.review;
  const candidates = review?.data?.candidates || [];
  const candidate = candidates[review.index];
  if (!candidate) {
    $("#reviewTranscript").textContent = translate("review.no_candidates");
    $("#reviewProgress").textContent = "";
    return;
  }
  const pendingCount = candidates.filter((item) => item.status === "PENDING").length;
  const progress = $("#reviewProgress");
  progress.replaceChildren(document.createTextNode(`${review.index + 1} / ${candidates.length} · ${reviewStatusLabel(candidate.status)} · `));
  if (pendingCount > 0) {
    const unresolved = document.createElement("button");
    unresolved.type = "button";
    unresolved.className = "review-unresolved-link";
    unresolved.textContent = `${pendingCount} ${translate("review.unresolved")}`;
    unresolved.addEventListener("click", (event) => {
      event.stopPropagation();
      const firstPending = candidates.findIndex((item) => item.status === "PENDING");
      if (firstPending >= 0) {
        review.editingNeighborId = null;
        review.index = firstPending;
        renderReview();
      }
    });
    progress.appendChild(unresolved);
  } else {
    progress.appendChild(document.createTextNode(`0 ${translate("review.unresolved")}`));
  }
  const transcript = $("#reviewTranscript");
  transcript.replaceChildren();
  const candidateBySegment = new Map(candidates.map((item) => [item.segment.id, item]));
  const candidatePartOwners = new Map();
  candidates.forEach((item) => {
    (item.reviewed_segments || []).forEach((part) => {
      if (part.id !== item.segment.id) candidatePartOwners.set(part.id, item);
    });
  });
  const activeSplitIds = new Set(
    (candidate.reviewed_segments || []).map((entry) => entry.id).filter((id) => id !== candidate.segment.id),
  );
  const neighborParts = (segment) => {
    if (!segment) return [];
    const sourceId = Number(segment.source_segment_id || segment.id);
    return (review.data.segments || [])
      .filter((entry) => Number(entry.id) === Number(segment.id) || Number(entry.source_segment_id) === sourceId)
      .slice()
      .sort((left, right) => Number(left.segment_number) - Number(right.segment_number) || Number(left.id) - Number(right.id));
  };
  const activeNeighborSegment = (review.data.segments || []).find((entry) => Number(entry.id) === Number(review.editingNeighborId));
  const activeNeighborPartIds = new Set(neighborParts(activeNeighborSegment).map((entry) => Number(entry.id)));
  (review.data.segments || []).forEach((segment) => {
    if (activeSplitIds.has(segment.id)) return;
    if (activeNeighborPartIds.has(Number(segment.id)) && Number(segment.id) !== Number(review.editingNeighborId)) return;
    const item = candidateBySegment.get(segment.id);
    const partOwner = candidatePartOwners.get(segment.id);
    if (!item && partOwner) return;
    const row = document.createElement("article");
    row.id = `review-segment-${segment.id}`;
    row.className = `review-transcript-segment ${item ? "is-candidate" : ""} ${item ? `review-status-${String(item.status || "PENDING").toLowerCase()}` : ""} ${item?.id === candidate.id ? "is-active" : ""}`;
    const meta = document.createElement("span");
    meta.className = "review-transcript-time";
    meta.textContent = `${formatSeconds(segment.start_second)}–${formatSeconds(segment.end_second)}`;
    const neighborPosition = candidate.previous?.id === segment.id
      ? "PREVIOUS"
      : (candidate.next?.id === segment.id ? "NEXT" : null);
    const isActiveNeighbor = neighborPosition !== null && review.editingNeighborId === segment.id;
    if (item?.id === candidate.id) renderActiveReviewRow(row, segment, item, review, meta);
    else if (isActiveNeighbor) renderActiveReviewRow(row, segment, {
      ...candidate,
      reviewed_segments: neighborParts(segment),
    }, review, meta, {
      isNeighbor: true,
      segmentId: segment.id,
      relativePosition: neighborPosition,
    });
    else {
      const parts = item?.reviewed_segments?.length
        ? item.reviewed_segments.slice().sort((left, right) => Number(left.segment_number) - Number(right.segment_number) || Number(left.id) - Number(right.id))
        : [segment];
      const partList = document.createElement("div");
      parts.forEach((part, partIndex) => {
        const partLine = document.createElement("div");
        partLine.className = "review-transcript-text";
        const partMeta = document.createElement("span");
        partMeta.className = "review-transcript-time";
        partMeta.textContent = `${formatSeconds(part.start_second)}–${formatSeconds(part.end_second)}`;
        partLine.appendChild(partMeta);
        const firstSpeaker = reviewSpeakerIntervals(part)[0];
        if (firstSpeaker) { const speaker = document.createElement("strong"); speaker.textContent = `${reviewSpeakerName(firstSpeaker)} `; partLine.appendChild(speaker); }
        const textValue = document.createElement(item ? "mark" : "span");
        if (item) textValue.className = "review-candidate-mark";
        textValue.textContent = part.text || "";
        if (item) textValue.addEventListener("click", (event) => { event.stopPropagation(); review.editingNeighborId = null; review.index = candidates.indexOf(item); renderReview(); });
        partLine.appendChild(textValue);
        if (item && partIndex === parts.length - 1) {
          const badge = document.createElement("span");
          badge.className = "review-status-badge";
          badge.textContent = reviewStatusLabel(item.status);
          partLine.appendChild(badge);
          appendReviewReasonToggle(partLine, item.id, item.reason);
        }
        if (!item && partIndex === parts.length - 1 && part.user_modification) {
          const badge = document.createElement("span");
          badge.className = "review-status-badge review-user-modified-badge";
          badge.textContent = translate("review.user_modified");
          partLine.appendChild(badge);
        }
        partList.appendChild(partLine);
      });
      row.appendChild(partList);
    }
    if (item && item.id !== candidate.id) {
      row.tabIndex = 0;
      const activateCandidate = () => { review.editingNeighborId = null; review.index = candidates.indexOf(item); renderReview(); };
      row.addEventListener("click", activateCandidate);
      row.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activateCandidate(); } });
    }
    if (!item && neighborPosition !== null && !partOwner) {
      row.classList.toggle("review-neighbor", candidate.id !== undefined);
      row.classList.toggle("review-neighbor-active", isActiveNeighbor);
      if (!isActiveNeighbor) {
        const activateNeighbor = (event) => {
          event.stopPropagation();
          review.editingNeighborId = segment.id;
          renderReview();
        };
        row.addEventListener("click", activateNeighbor);
        row.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activateNeighbor(event); }
        });
        row.tabIndex = 0;
      }
    }
    transcript.appendChild(row);
  });
  $("#reviewPrevious").disabled = review.index <= 0;
  $("#reviewNext").disabled = review.index >= candidates.length - 1;
  $("#reviewPrevious").setAttribute("aria-label", translate("review.previous_label"));
  $("#reviewNext").setAttribute("aria-label", translate("review.next_label"));
  const target = document.getElementById(`review-segment-${review.editingNeighborId || candidate.segment.id}`);
  target?.scrollIntoView({ block: "center" });
  const video = $("#reviewVideo");
  video.__reviewCandidateId = candidate.id;
  video.__reviewStart = Math.max(0, Number(candidate.segment.start_second) - 5);
  video.__reviewEnd = Number(candidate.segment.end_second) + 5;
  const seek = () => {
    video.currentTime = video.__reviewStart;
    video.__reviewSeekHandler = null;
  };
  if (video.readyState >= 1) seek();
  else {
    if (video.__reviewSeekHandler) video.removeEventListener("loadedmetadata", video.__reviewSeekHandler);
    video.__reviewSeekHandler = seek;
    video.addEventListener("loadedmetadata", seek, { once: true });
  }
  if (!video.__reviewEndHandler) {
    video.__reviewEndHandler = () => {
      if (video.currentTime >= video.__reviewEnd) {
        video.pause();
        video.currentTime = video.__reviewStart;
      }
    };
    video.addEventListener("timeupdate", video.__reviewEndHandler);
  }
  if (!video.__reviewReplayHandler) {
    video.__reviewReplayHandler = () => {
      if (video.currentTime >= video.__reviewEnd - 0.05) video.currentTime = video.__reviewStart;
    };
    video.addEventListener("play", video.__reviewReplayHandler);
  }
}

function reviewSpeakerOptions(review) {
  const options = new Map();
  (review.data.segments || []).flatMap((entry) => entry.speakers || []).forEach((entry) => options.set(entry.transcript_participant_id, entry));
  return options;
}

function appendSpeakerOptions(select, options, currentValue) {
  const system = document.createElement("option");
  system.value = "__SYSTEM_NOTICE__";
  system.textContent = translate("review.system_notice");
  select.appendChild(system);
  const unknown = document.createElement("option");
  unknown.value = "__UNKNOWN_SPEAKER__";
  unknown.textContent = translate("participants.unknown");
  select.appendChild(unknown);
  options.forEach((entry, id) => {
    const option = document.createElement("option");
    option.value = String(id);
    option.textContent = entry.participant_name || entry.speaker_label;
    select.appendChild(option);
  });
  select.value = currentValue || "";
}

function speakerSelectionValue(segment) {
  const speaker = reviewSpeakerIntervals(segment)[0];
  if (speaker?.transcript_participant_id) return String(speaker.transcript_participant_id);
  return segment?.segment_type === "SYSTEM_NOTICE" ? "__SYSTEM_NOTICE__" : "__UNKNOWN_SPEAKER__";
}

function participantIdFromSelection(value) {
  return value && value !== "__SYSTEM_NOTICE__" && value !== "__UNKNOWN_SPEAKER__" ? Number(value) : null;
}

function appendReviewReasonToggle(container, candidateId, reason) {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "review-reason-toggle";
  toggle.textContent = "i";
  toggle.title = translate("review.reason_info");
  toggle.setAttribute("aria-label", translate("review.reason_info"));
  const details = document.createElement("span");
  details.className = "review-reason-details";
  details.hidden = true;
  details.textContent = `${candidateId}: ${reason || ""}`;
  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    details.hidden = !details.hidden;
  });
  container.append(toggle, details);
}

function renderActiveReviewRow(row, segment, candidate, review, meta, editContext = {}) {
  row.classList.add("review-editing");
  const persistedParts = (candidate.reviewed_segments || []).slice().sort((left, right) => Number(left.segment_number) - Number(right.segment_number) || Number(left.id) - Number(right.id));
  if (editContext.isNeighbor && persistedParts.length > 0) {
    meta.textContent = `${formatSeconds(persistedParts[0].start_second)}–${formatSeconds(persistedParts[persistedParts.length - 1].end_second)}`;
  }
  const text = document.createElement("div");
  text.className = "review-inline-line";
  text.appendChild(meta);
  const firstSpeaker = reviewSpeakerIntervals(segment)[0];
  const editor = document.createElement("textarea");
  editor.className = "review-inline-text";
  editor.value = segment.text || "";
  editor.rows = editor.value.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 120)), 0);
  const options = reviewSpeakerOptions(review);
  const currentSpeaker = speakerSelectionValue(segment);
  const speakerSelect = document.createElement("select");
  speakerSelect.className = "review-inline-speaker";
  appendSpeakerOptions(speakerSelect, options, currentSpeaker);
  text.append(speakerSelect, editor);
  row.appendChild(text);

  const controls = document.createElement("div");
  controls.className = "review-inline-controls";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "results-button review-inline-save";
  save.textContent = candidate.status === "PENDING" ? translate("review.confirm") : translate("review.confirmed");
  const splitState = { position: null, left: null, right: null, leftSpeaker: currentSpeaker, rightSpeaker: currentSpeaker };
  const splitParts = document.createElement("div");
  splitParts.className = "review-split-parts";
  const proposalLabel = document.createElement("div");
  proposalLabel.className = "review-split-proposal";
  const editHint = document.createElement("div");
  editHint.className = "review-edit-hint";
  editHint.textContent = translate("review.edit_hint");
  function saveCurrent() {
    const activeEditor = editContext.persistedEditor || editor;
    const activeSpeaker = editContext.persistedSpeaker || speakerSelect;
    const originalText = editContext.persistedPart ? (editContext.persistedPart.text || "") : (segment.text || "");
    const originalSpeaker = editContext.persistedPart
      ? speakerSelectionValue(editContext.persistedPart)
      : currentSpeaker;
    saveInlineCandidate(candidate, activeEditor, activeSpeaker, splitState, save, originalText, originalSpeaker, editContext);
  }
  function markDirty() {
    save.disabled = false;
    save.textContent = translate("review.confirm");
  }
  function activatePersistedPart(part) {
    if (editContext.isNeighbor) {
      editContext.segmentId = Number(part.id);
      editContext.mergeSegmentGroup = false;
    } else {
      editContext.reviewedSegmentId = Number(part.id);
      editContext.reviewedStartSecond = Number(part.start_second);
      editContext.reviewedEndSecond = Number(part.end_second);
    }
    editContext.persistedPart = part;
    editor.value = part.text || "";
    editor.rows = editor.value.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 120)), 0);
    const partSpeaker = speakerSelectionValue(part);
    speakerSelect.value = partSpeaker;
    splitState.position = null;
    splitState.left = null;
    splitState.right = null;
    splitState.leftSpeaker = partSpeaker;
    splitState.rightSpeaker = partSpeaker;
    save.disabled = false;
    save.textContent = translate("review.confirm");
  }
  function renderSplit(position, left, right, leftSpeaker, rightSpeaker, boundaryOverride = null, endOverride = null, persistedParts = null) {
    if (!position || position > editor.value.length || (position === editor.value.length && right == null)) return;
    splitState.position = position;
    splitState.left = left ?? editor.value.slice(0, position).trimEnd();
    splitState.right = right ?? editor.value.slice(position).trimStart();
    const defaultSpeaker = editContext.reviewedSegmentId
      ? (speakerSelect.value || currentSpeaker)
      : currentSpeaker;
    splitState.leftSpeaker = leftSpeaker || defaultSpeaker;
    splitState.rightSpeaker = rightSpeaker || defaultSpeaker;
    splitParts.replaceChildren();
    const definitions = persistedParts
      ? persistedParts.map((part) => ({ side: null, value: part.text || "", selected: speakerSelectionValue(part), part }))
      : [["left", splitState.left, splitState.leftSpeaker], ["right", splitState.right, splitState.rightSpeaker]].map(([side, value, selected]) => ({ side, value, selected, part: null }));
    definitions.forEach(({ side, value, selected, part }) => {
      const partRow = document.createElement("div"); partRow.className = "review-split-part";
      const partTime = document.createElement("span"); partTime.className = "review-split-time";
      const proposedBoundary = editContext.isNeighbor || editContext.reviewedSegmentId || persistedParts
        ? NaN
        : candidate.proposed_boundary_second == null
        ? NaN
        : Number(candidate.proposed_boundary_second);
      const overrideBoundary = boundaryOverride == null ? NaN : Number(boundaryOverride);
      const reviewStart = editContext.reviewedSegmentId && Number.isFinite(editContext.reviewedStartSecond)
        ? editContext.reviewedStartSecond
        : Number(segment.start_second);
      const reviewEnd = editContext.reviewedSegmentId && Number.isFinite(editContext.reviewedEndSecond)
        ? editContext.reviewedEndSecond
        : Number(segment.end_second);
      const boundary = Number.isFinite(proposedBoundary)
        ? proposedBoundary
        : Number.isFinite(overrideBoundary)
          ? overrideBoundary
        : reviewStart + (reviewEnd - reviewStart) * (position / Math.max(1, editor.value.length));
      const partStart = part ? Number(part.start_second) : (side === "left" ? reviewStart : boundary);
      const overrideEnd = endOverride == null ? NaN : Number(endOverride);
      const partEnd = part ? Number(part.end_second) : (side === "left" ? boundary : (Number.isFinite(overrideEnd) ? overrideEnd : reviewEnd));
      partTime.textContent = `${formatSeconds(partStart)}–${formatSeconds(partEnd)}`;
      const partText = document.createElement("textarea"); partText.value = value; partText.rows = value.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 120)), 0); partText.className = "review-inline-text";
      const partSpeaker = document.createElement("select"); appendSpeakerOptions(partSpeaker, options, selected);
      if (persistedParts) {
        const activatePart = () => {
          activatePersistedPart(part);
          editContext.persistedEditor = partText;
          editContext.persistedSpeaker = partSpeaker;
          splitState.position = null;
          splitState.leftSpeaker = partSpeaker.value || currentSpeaker;
          splitState.rightSpeaker = partSpeaker.value || currentSpeaker;
        };
        partText.addEventListener("focus", activatePart);
        partText.addEventListener("click", activatePart);
        partSpeaker.addEventListener("focus", activatePart);
        partSpeaker.addEventListener("change", () => { activatePart(); markDirty(); });
        partText.addEventListener("input", () => { activatePart(); markDirty(); });
        partRow.append(partTime, partSpeaker, partText);
      } else {
        partText.addEventListener("input", () => { splitState[side] = partText.value; markDirty(); });
        partSpeaker.addEventListener("change", () => { splitState[`${side}Speaker`] = partSpeaker.value; markDirty(); });
        partRow.append(partTime, partSpeaker, partText);
      }
      splitParts.appendChild(partRow);
    });
    text.hidden = true; text.classList.add("review-original-hidden"); editor.hidden = true; speakerSelect.hidden = true; splitParts.hidden = false;
    splitButton.hidden = true;
    splitReset.hidden = false;
  }
  function activateSplit() {
    const activeEditor = editContext.persistedEditor || editor;
    const position = activeEditor.selectionStart;
    if (!position || position >= activeEditor.value.length) return;
    editContext.mergeSegmentGroup = false;
    editContext.persistedGroupActive = false;
    if (editContext.persistedEditor) {
      editor.value = activeEditor.value;
      speakerSelect.value = editContext.persistedSpeaker?.value || currentSpeaker;
      splitState.leftSpeaker = speakerSelect.value || currentSpeaker;
      splitState.rightSpeaker = speakerSelect.value || currentSpeaker;
      editContext.persistedEditor = null;
      editContext.persistedSpeaker = null;
      text.hidden = false;
      editor.hidden = false;
      speakerSelect.hidden = false;
    }
    renderSplit(position);
  }
  const splitButton = document.createElement("button");
  splitButton.type = "button";
  splitButton.className = "secondary-button review-inline-split";
  splitButton.textContent = translate("review.split_here");
  splitButton.addEventListener("click", activateSplit);
  const splitReset = document.createElement("button");
  splitReset.type = "button"; splitReset.className = "secondary-button review-inline-reset";
  splitReset.textContent = translate("review.remove_split"); splitReset.hidden = true;
  splitReset.addEventListener("click", () => {
    const mergingSavedGroup = editContext.isNeighbor && editContext.persistedGroupActive && persistedParts.length > 1;
    if (mergingSavedGroup) {
      editContext.segmentId = Number(persistedParts[0].id);
      editContext.mergeSegmentGroup = true;
      editContext.persistedPart = null;
      editContext.persistedEditor = null;
      editContext.persistedSpeaker = null;
      editor.value = persistedParts.map((part) => part.text || "").join("\n");
      editor.rows = editor.value.split("\n").reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 120)), 0);
      const firstPartSpeaker = reviewSpeakerIntervals(persistedParts[0])[0]?.transcript_participant_id;
      speakerSelect.value = firstPartSpeaker ? String(firstPartSpeaker) : speakerSelectionValue(persistedParts[0]);
      splitState.left = null;
      splitState.right = null;
      splitState.leftSpeaker = speakerSelect.value;
      splitState.rightSpeaker = speakerSelect.value;
    }
    splitState.position = null;
    proposalLabel.hidden = true;
    splitParts.hidden = true;
    text.hidden = false;
    text.classList.remove("review-original-hidden");
    editor.hidden = false;
    speakerSelect.hidden = false;
    splitButton.hidden = false;
    splitReset.hidden = true;
    if (!mergingSavedGroup) editContext.persistedGroupActive = false;
    save.disabled = false;
    save.textContent = translate("review.confirm");
  });
  editor.addEventListener("input", markDirty);
  speakerSelect.addEventListener("change", () => { if (speakerSelect.value === "__SYSTEM_NOTICE__") speakerSelect.dataset.segmentType = "SYSTEM_NOTICE"; else speakerSelect.dataset.segmentType = "SPEECH"; markDirty(); });
  save.addEventListener("click", saveCurrent);
  controls.append(splitButton, splitReset, save);
  appendReviewReasonToggle(controls, candidate.id, candidate.reason);
  splitParts.hidden = true;
  proposalLabel.hidden = true;
  splitButton.hidden = false;
  row.append(editHint, splitParts, controls);
  save.disabled = editContext.isNeighbor ? false : candidate.status !== "PENDING";
  editContext.persistedGroupActive = Boolean(editContext.isNeighbor && persistedParts.length > 1);
  if ((editContext.isNeighbor ? persistedParts.length > 1 : candidate.status !== "PENDING" && persistedParts.length > 1)) {
    const leftPart = persistedParts[0];
    const rightPart = persistedParts[1];
    const leftSpeaker = speakerSelectionValue(leftPart);
    const rightSpeaker = speakerSelectionValue(rightPart);
    const boundary = Number(leftPart.end_second);
    renderSplit(String(leftPart.text || "").length, leftPart.text, rightPart.text, leftSpeaker, rightSpeaker, boundary, Number(rightPart.end_second), persistedParts);
    splitButton.hidden = false;
    splitReset.hidden = false;
  }
  if (!editContext.isNeighbor && candidate.status === "PENDING" && Number.isInteger(candidate.proposed_split_at)) {
    proposalLabel.textContent = translate("review.proposed_split");
    proposalLabel.hidden = false;
    row.insertBefore(proposalLabel, splitParts);
    if (typeof candidate.proposed_text === "string") editor.value = candidate.proposed_text;
    const left = editor.value.slice(0, candidate.proposed_split_at).trimEnd();
    const right = editor.value.slice(candidate.proposed_split_at).trimStart();
    renderSplit(candidate.proposed_split_at, left, right,
      String(candidate.proposed_left_speaker || currentSpeaker),
      String(candidate.proposed_right_speaker || currentSpeaker));
  }
}

async function saveInlineCandidate(candidate, editor, speaker, splitState, button, originalText = "", originalSpeaker = "", editContext = {}) {
  button.disabled = true;
  try {
    // The text may have been edited after the split was chosen.  Recalculate
    // the boundary from the current left part instead of sending the old
    // selection offset.
    const splitAt = splitState.position !== null ? splitState.left.length : null;
    const proposalText = typeof candidate.proposed_text === "string" ? candidate.proposed_text : originalText;
    const proposalAccepted = candidate.candidate_type === "SPEAKER_BOUNDARY"
      && Number.isInteger(candidate.proposed_split_at)
      && splitAt === candidate.proposed_split_at
      && splitState.left === proposalText.slice(0, splitAt).trimEnd()
      && splitState.right === proposalText.slice(splitAt).trimStart()
      && String(splitState.leftSpeaker || "") === String(candidate.proposed_left_speaker || "")
      && String(splitState.rightSpeaker || "") === String(candidate.proposed_right_speaker || "");
    const speakerUnchanged = String(speaker.value || "") === String(originalSpeaker || "");
    const unchanged = splitState.position === null && editor.value === originalText && speakerUnchanged;
    const status = editContext.isNeighbor
      ? candidate.status
      : editContext.reviewedSegmentId
        ? "MODIFIED"
      : (proposalAccepted ? "ACCEPTED" : (unchanged ? "REJECTED" : "MODIFIED"));
    // For an untouched proposal keep the exact source text (including
    // whitespace/newlines).  Modified splits continue to use the edited
    // parts joined with a single separator.
    const splitText = proposalAccepted
      ? proposalText
      : (splitState.position !== null ? `${splitState.left} ${splitState.right}` : editor.value);
    const result = await request(`/jobs/${state.review.jobId}/review-draft`, {
      method: "PUT",
      body: JSON.stringify({
        candidate_id: candidate.id,
        status,
        text: editContext.isNeighbor ? splitText : (status === "REJECTED" ? null : splitText),
        segment_type: speaker.value === "__SYSTEM_NOTICE__" ? "SYSTEM_NOTICE" : "SPEECH",
        split_at: splitAt,
        left_transcript_participant_id: splitState.position !== null
          ? participantIdFromSelection(splitState.leftSpeaker)
          : participantIdFromSelection(speaker.value),
        right_transcript_participant_id: splitState.position !== null
          ? participantIdFromSelection(splitState.rightSpeaker)
          : null,
        speaker_assignment: editContext.isNeighbor && editContext.mergeSegmentGroup
          ? (speaker.value === "__UNKNOWN_SPEAKER__"
            ? "UNKNOWN"
            : (participantIdFromSelection(speaker.value) !== null ? "PARTICIPANT" : null))
          : null,
        reviewed_segment_id: editContext.reviewedSegmentId || null,
        target_segment_id: editContext.isNeighbor ? editContext.segmentId : null,
        relative_position: editContext.isNeighbor ? editContext.relativePosition : null,
        merge_segment_group: Boolean(editContext.isNeighbor && editContext.mergeSegmentGroup),
      }),
    });
    state.review.data = await request(`/jobs/${state.review.jobId}/review`);
    state.review.editingNeighborId = null;
    $("#reviewMessage").textContent = "";
    $("#reviewMessage").classList.remove("error");
    renderReview();
  } catch (error) {
    const reason = String(error?.message || "").trim();
    $("#reviewMessage").textContent = reason
      ? `${translate("review.save_failed")} ${reason}`
      : translate("review.save_failed");
    $("#reviewMessage").classList.add("error");
  } finally { button.disabled = false; }
}

async function showReview(jobId) {
  const dialog = $("#reviewViewer");
  const message = $("#reviewMessage");
  state.review = { jobId, index: 0, player: null, data: null };
  message.textContent = translate("review.loading");
  $("#reviewTranscript").replaceChildren();
  dialog.showModal();
  try {
    state.review.data = await request(`/jobs/${jobId}/review`);
    message.textContent = "";
    if (state.review.data.media?.url) setupReviewPlayer(state.review.data.media.url);
    renderReview();
  } catch (error) {
    message.textContent = error.message;
  }
}

function buildArtifactLinks(artifacts, jobId) {
  const wrapper = document.createElement("div");
  const heading = document.createElement("h3");
  heading.textContent = translate("artifacts.title");
  wrapper.appendChild(heading);
  const primary = [];
  const seenPrimaryTypes = new Set();
  const primaryArtifacts = artifacts
    .filter((artifact) => ["MD", "VTT"].includes(artifactCategory(artifact)))
    .sort((left, right) => {
      const order = { MD: 0, VTT: 1 };
      return order[artifactCategory(left)] - order[artifactCategory(right)];
    });
  primaryArtifacts.forEach((artifact) => {
    const category = artifactCategory(artifact);
    if (!seenPrimaryTypes.has(category)) {
      seenPrimaryTypes.add(category);
      primary.push(artifact);
    }
  });
  const technical = artifacts.filter((artifact) => !["MD", "VTT"].includes(artifactCategory(artifact)));
  const primaryList = document.createElement("ul");
  primary.forEach((artifact) => primaryList.appendChild(buildArtifactLink(artifact, jobId)));
  wrapper.appendChild(primaryList);
  if (technical.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = translate("artifacts.technical");
    const technicalList = document.createElement("ul");
    technical.forEach((artifact) => technicalList.appendChild(buildArtifactLink(artifact, jobId)));
    details.append(summary, technicalList);
    wrapper.appendChild(details);
  }
  return wrapper;
}

function artifactCategory(artifact) {
  const type = String(artifact.artifact_type || "").toUpperCase();
  if (type === "MD" || type.endsWith("_MD") || type.includes("TRANSCRIPT_MARKDOWN")) return "MD";
  if (type === "VTT" || type.endsWith("_VTT")) return "VTT";
  return type;
}

function buildArtifactLink(artifact, jobId) {
  const row = document.createElement("li");
  const link = document.createElement("a");
  link.href = `${API_BASE}/jobs/${jobId}/artifacts/${artifact.id}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openResultsViewer(jobId);
  });
  link.textContent = artifactCategory(artifact) === "MD"
    ? translate("artifacts.transcript")
    : artifactCategory(artifact) === "VTT"
      ? translate("artifacts.vtt")
      : `${artifact.artifact_type} (${artifact.size_byte} B)`;
  row.appendChild(link);
  return row;
}

function artifactDisplayName(artifact) {
  const category = artifactCategory(artifact);
  const type = String(artifact.artifact_type || "").toUpperCase();
  if (type === "REVIEWED_TRANSCRIPT_MARKDOWN" || type === "REVIEWED_DRAFT_MD") return translate("artifacts.transcript");
  if (type === "AUTOMATIC_TRANSCRIPT_MARKDOWN") return translate("artifacts.transcript_automatic");
  if (type === "JUTUSTA_EE_TRANSCRIPT_MARKDOWN") return translate("artifacts.transcript_jutusta_ee");
  if (type === "JUTUSTA_EE_COMPARISON_MARKDOWN") return translate("artifacts.comparison_jutusta_ee");
  if (type === "JUTUSTA_EE_COMPARISON_JSON") return `${translate("artifacts.comparison_jutusta_ee")} (JSON)`;
  if (type === "JUTUSTA_EE_SOURCE_JSON" || type === "JUTUSTA_EE_SOURCE_TEXT") return `${translate("artifacts.source_jutusta_ee")} (${type.endsWith("JSON") ? "JSON" : "TXT"})`;
  if (type === "JUTUSTA_EE_RUN_METADATA_JSON") return translate("artifacts.metadata_jutusta_ee");
  if (category === "MD") return `${translate("artifacts.transcript_version")} #${artifact.id}`;
  if (category === "VTT") return translate("artifacts.vtt");
  return `${artifact.artifact_type} (${artifact.size_byte} B)`;
}

function artifactDownloadName(artifact) {
  const category = artifactCategory(artifact);
  const type = String(artifact.artifact_type || "").toUpperCase();
  if (type === "JUTUSTA_EE_TRANSCRIPT_MARKDOWN") return "jutusta-ee-transkriptsioon.md";
  if (type === "JUTUSTA_EE_COMPARISON_MARKDOWN") return "jutusta-ee-vordlus.md";
  if (type === "JUTUSTA_EE_COMPARISON_JSON") return "jutusta-ee-vordlus.json";
  if (type === "JUTUSTA_EE_SOURCE_JSON") return "jutusta-ee-lahtevaljund.json";
  if (type === "JUTUSTA_EE_SOURCE_TEXT") return "jutusta-ee-lahtevaljund.txt";
  if (type === "JUTUSTA_EE_RUN_METADATA_JSON") return "jutusta-ee-metaandmed.json";
  if (category === "VTT") return "saate-subtiitrid.vtt";
  if (category === "MD") return "transkriptsioon.md";
  const extension = String(artifact.artifact_type || "json").toLowerCase().split("_").pop() || "json";
  return `tehniline-fail.${extension}`;
}

function populateArtifactViewer(artifacts, jobId) {
  const select = $("#artifactViewerSelect");
  const ordered = [...artifacts].sort((left, right) => {
    const rank = (artifact) => {
      const type = String(artifact.artifact_type || "").toUpperCase();
      if (type === "REVIEWED_TRANSCRIPT_MARKDOWN" || type === "REVIEWED_DRAFT_MD") return 0;
      if (type === "AUTOMATIC_TRANSCRIPT_MARKDOWN") return 1;
      if (type === "JUTUSTA_EE_TRANSCRIPT_MARKDOWN") return 2;
      if (type === "JUTUSTA_EE_COMPARISON_MARKDOWN") return 3;
      if (artifactCategory(artifact) === "MD") return 4;
      if (artifactCategory(artifact) === "VTT") return 5;
      return 6;
    };
    const leftOrder = rank(left);
    const rightOrder = rank(right);
    return leftOrder - rightOrder || Number(left.id) - Number(right.id);
  });
  select.replaceChildren();
  ordered.forEach((artifact) => {
    const option = document.createElement("option");
    option.value = String(artifact.id);
    option.textContent = artifactDisplayName(artifact);
    select.appendChild(option);
  });
  select.onchange = () => {
    const artifact = ordered.find((item) => String(item.id) === select.value);
    if (artifact) loadArtifactIntoViewer(artifact, jobId);
  };
  if (ordered.length) {
    select.value = String(ordered[0].id);
    loadArtifactIntoViewer(ordered[0], jobId);
  }
}

async function loadArtifactIntoViewer(artifact, jobId) {
  const dialog = $("#artifactViewer");
  const message = $("#artifactViewerMessage");
  const content = $("#artifactViewerContent");
  const download = $("#artifactViewerDownload");
  const url = `${API_BASE}/jobs/${jobId}/artifacts/${artifact.id}`;
  download.dataset.url = url;
  download.dataset.artifactType = artifactCategory(artifact);
  download.dataset.downloadName = artifactDownloadName(artifact);
  message.textContent = translate("artifacts.loading");
  content.textContent = "";
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const category = artifactCategory(artifact);
    if (category === "MD") {
      content.classList.remove("is-vtt", "is-raw");
      content.innerHTML = renderMarkdown(text);
    } else {
      content.classList.add("is-vtt", "is-raw");
      if (category !== "VTT") {
        try {
          content.textContent = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          content.textContent = text;
        }
      } else {
        content.textContent = text;
      }
    }
    if (category === "MD") content.classList.remove("is-raw");
    message.textContent = "";
  } catch (error) {
    message.textContent = error.message;
  }
}

async function openResultsViewer(jobId) {
  const dialog = $("#artifactViewer");
  const message = $("#artifactViewerMessage");
  const content = $("#artifactViewerContent");
  const select = $("#artifactViewerSelect");
  select.replaceChildren();
  select.closest(".artifact-viewer-document")?.classList.toggle("hidden", !isAdmin());
  content.textContent = "";
  message.textContent = translate("artifacts.loading");
  dialog.showModal();
  try {
    const artifacts = await request(`/jobs/${jobId}/artifacts`);
    populateArtifactViewer(artifacts, jobId);
    message.textContent = artifacts.length ? "" : translate("history.loading_results");
  } catch (error) {
    message.textContent = error.message;
  }
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function renderInlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function renderMarkdown(markdown) {
  return markdown.split(/\r?\n/).map((line) => {
    if (!line.trim()) return "";
    if (line.startsWith("# ")) return `<h1>${renderInlineMarkdown(line.slice(2))}</h1>`;
    if (line.startsWith("> ")) return `<blockquote>${renderInlineMarkdown(line.slice(2))}</blockquote>`;
    const segment = line.match(/^\*\*([^*]+)\*\* \(\*([^*]+)\*\): (.*)$/);
    if (segment) {
      return `<p class="transcript-segment"><strong>${escapeHtml(segment[1])}</strong> <span class="transcript-time">${escapeHtml(segment[2])}</span><br>${renderInlineMarkdown(segment[3])}</p>`;
    }
    return `<p>${renderInlineMarkdown(line)}</p>`;
  }).join("");
}

$("#errorViewerOk").addEventListener("click", () => $("#errorViewer").close());
$("#jobInfoClose").addEventListener("click", () => $("#jobInfoViewer").close());
$("#jobHistoryClose").addEventListener("click", () => $("#jobHistoryViewer").close());
$("#participantReviewClose").addEventListener("click", () => {
  destroyParticipantPlayers();
  $("#participantReviewViewer").close();
});
$("#participantReviewSave").addEventListener("click", () => saveParticipantReview());
$("#participantReviewViewer").addEventListener("close", destroyParticipantPlayers);
$("#participantDefaultsConfirm").addEventListener("cancel", (event) => event.preventDefault());
$("#reviewClose").addEventListener("click", () => $("#reviewViewer").close());
$("#reviewPrevious").addEventListener("click", () => { if (state.review?.index > 0) { state.review.editingNeighborId = null; state.review.index -= 1; renderReview(); } });
$("#reviewNext").addEventListener("click", () => { if (state.review && state.review.index < state.review.data.candidates.length - 1) { state.review.editingNeighborId = null; state.review.index += 1; renderReview(); } });
$("#reviewViewer").addEventListener("close", destroyReviewPlayer);

$("#artifactViewerClose").addEventListener("click", () => $("#artifactViewer").close());
$("#artifactViewerDownload").addEventListener("click", async () => {
  const button = $("#artifactViewerDownload");
  try {
    const response = await fetch(button.dataset.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = button.dataset.downloadName || "tulemus";
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  } catch (error) {
    $("#artifactViewerMessage").textContent = error.message;
  }
});
$("#artifactViewer").addEventListener("click", (event) => {
  if (event.target === $("#artifactViewer")) $("#artifactViewer").close();
});
$("#transcriptViewerClose").addEventListener("click", () => $("#transcriptViewer").close());
$("#transcriptViewer").addEventListener("close", () => {
  destroyTranscriptPlayer();
  state.transcriptViewer = null;
  $("#transcriptVideo").removeAttribute("src");
  $("#transcriptVideo").load();
});
$("#transcriptViewer").addEventListener("click", (event) => {
  if (event.target === $("#transcriptViewer")) $("#transcriptViewer").close();
});
$("#transcriptVersionSelect").addEventListener("change", (event) => loadTranscriptVersion(Number(event.target.value)));
$("#closeTranscriptVideo").addEventListener("click", () => {
  saveTranscriptProgress();
  $("#transcriptVideo").pause();
  $("#transcriptVideoContainer").hidden = true;
});
$("#followTranscript").addEventListener("click", () => {
  setTranscriptFollowing(true);
  updateTranscriptSegment($("#transcriptVideo").currentTime || 0, true);
});
$("#transcriptContent").addEventListener("wheel", () => setTranscriptFollowing(false), { passive: true });
$("#transcriptContent").addEventListener("touchstart", () => setTranscriptFollowing(false), { passive: true });
$("#transcriptContent").addEventListener("pointerdown", () => setTranscriptFollowing(false));
$("#transcriptVideo").addEventListener("timeupdate", () => {
  const video = $("#transcriptVideo");
  updateTranscriptSegment(video.currentTime, true);
  const viewer = state.transcriptViewer;
  if (viewer && Math.abs(video.currentTime - viewer.lastProgressSavedAt) >= 5) saveTranscriptProgress();
});
$("#transcriptVideo").addEventListener("pause", saveTranscriptProgress);
$("#transcriptVideo").addEventListener("ended", () => {
  const viewer = state.transcriptViewer;
  if (viewer) localStorage.removeItem(transcriptProgressKey(viewer.jobId));
});
window.addEventListener("pagehide", saveTranscriptProgress);

function renderHistory() {
  const container = $("#historyList");
  const historyCard = $("#historyCard");
  container.replaceChildren();
  if (!state.historyJobs.length) {
    historyCard.classList.add("hidden");
    return;
  }
  historyCard.classList.remove("hidden");
  renderDiarizationNotice();
  state.historyJobs.forEach((job) => {
    const item = document.createElement("article");
    item.className = "history-item";
    item.dataset.jobId = String(job.id);
    const head = document.createElement("div");
    head.className = "history-item-head";
    const title = document.createElement("div");
    title.className = "history-title";
    title.appendChild(document.createTextNode(job.title || job.submitted_url));
    if (job.published_date) {
      const date = document.createElement("span");
      date.className = "history-title-date history-inline-label";
      date.textContent = formatLocalDateOnly(job.published_date);
      title.appendChild(date);
    }
    const status = document.createElement("span");
    status.className = "status-badge";
    renderStatusBadge(status, job);
    status.classList.toggle("is-stale", state.staleHistoryJobIds.has(job.id));
    const statusColumn = document.createElement("div");
    statusColumn.className = "history-status-column";
    statusColumn.appendChild(status);
    head.append(title, statusColumn);
    const assignedParticipants = job.participants?.assigned_names || [];
    let participantsRow = null;
    if (assignedParticipants.length) {
      participantsRow = document.createElement("div");
      participantsRow.className = "history-assigned-participants-row";
      const label = document.createElement("span");
      label.className = "history-participants-label";
      label.textContent = `${translate("history.assigned_participants")}:`;
      participantsRow.appendChild(label);
      assignedParticipants.forEach((name) => {
        const badge = document.createElement("span");
        badge.className = "history-participant-badge history-inline-label";
        badge.textContent = name;
        participantsRow.appendChild(badge);
      });
    }
    const meta = document.createElement("div");
    meta.className = "history-meta";
    const id = document.createElement("span");
    id.textContent = `#${job.id}`;
    const submitted = document.createElement("span");
    submitted.textContent = `${translate("history.submitted")}: ${formatLocalDate(job.submitted_at)}`;
    meta.append(id, submitted);
    if (job.error_message) {
      const error = document.createElement("span");
      error.textContent = job.error_message;
      meta.appendChild(error);
    }
    item.append(head);
    if (participantsRow) item.appendChild(participantsRow);
    item.appendChild(meta);
    const actions = document.createElement("div");
    actions.className = "history-actions";
    const infoButton = document.createElement("button");
    infoButton.type = "button";
    infoButton.className = "secondary-button";
    infoButton.textContent = translate("history.info");
    infoButton.addEventListener("click", () => showJobInfo(job.id));
    actions.appendChild(infoButton);
    if (isAdmin()) {
      const historyButton = document.createElement("button");
      historyButton.type = "button";
      historyButton.className = "secondary-button";
      historyButton.textContent = translate("history.processing");
      historyButton.addEventListener("click", () => showJobHistory(job.id));
      actions.appendChild(historyButton);
    }
    if (isAdmin() && job.status === "CANCELLED") {
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "results-button";
      retryButton.textContent = translate("history.retry");
      retryButton.addEventListener("click", () => retryHistoryJob(job.id, retryButton));
      actions.appendChild(retryButton);
    }
    if ((isAdmin() && ["WAITING_FOR_PARTICIPANTS", "IN_REVIEW", "FINISHED"].includes(job.status))
        || (!isAdmin() && job.has_transcript)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "results-button";
      button.textContent = translate("history.results");
      button.addEventListener("click", () => openResultsViewer(job.id));
      actions.appendChild(button);
    }
    if (job.has_transcript) {
      const viewButton = document.createElement("button");
      viewButton.type = "button";
      viewButton.className = "results-button";
      viewButton.textContent = translate("viewer.view");
      viewButton.addEventListener("click", () => showTranscriptViewer(job.id));
      actions.appendChild(viewButton);
    }
    const queueState = String(job.background_operation?.status || "").toUpperCase();
    if (isAdmin() && !["CLAIMED", "RUNNING"].includes(queueState)) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "danger-button";
      deleteButton.textContent = translate("delete.button");
      deleteButton.addEventListener("click", () => confirmDeleteJob(job));
      actions.appendChild(deleteButton);
    }
    if (isAdmin() && job.status === "WAITING_FOR_PARTICIPANTS") {
      const participantsButton = document.createElement("button");
      participantsButton.type = "button";
      participantsButton.className = "results-button history-participant-action";
      const participantCounts = job.participants;
      participantsButton.textContent = participantCounts
        ? `${translate("history.participants")} (${participantCounts.total}/${participantCounts.unresolved})`
        : translate("history.participants");
      participantsButton.addEventListener("click", () => showParticipantReview(job.id));
      actions.appendChild(participantsButton);
    }
    if (isAdmin() && job.status === "IN_REVIEW") {
      const reviewButton = document.createElement("button");
      reviewButton.type = "button";
      reviewButton.className = "results-button history-participant-action";
      const reviewCounts = job.review;
      reviewButton.textContent = reviewCounts
        ? `${translate("history.review")} (${reviewCounts.total}/${reviewCounts.pending})`
        : translate("history.review");
      reviewButton.addEventListener("click", () => showReview(job.id));
      actions.appendChild(reviewButton);
    }
    item.appendChild(actions);
    container.appendChild(item);
  });
}

function renderDiarizationNotice() {
  const notice = $("#diarizationNotice");
  // MVP3 queue state is authoritative in the shared ORDS service. The old
  // local concurrency counter must not be presented as a queue status.
  notice.classList.add("hidden");
  notice.replaceChildren();
}

function appendInfoRow(container, label, value) {
  if (value === null || value === undefined || value === "") return;
  const row = document.createElement("div");
  const name = document.createElement("dt");
  name.textContent = label;
  const text = document.createElement("dd");
  text.textContent = String(value);
  row.append(name, text);
  container.appendChild(row);
}

async function showJobInfo(jobId) {
  const dialog = $("#jobInfoViewer");
  const content = $("#jobInfoContent");
  content.textContent = translate("history.loading_info");
  dialog.showModal();
  try {
    const job = await request(`/jobs/${jobId}`);
    const grid = document.createElement("dl");
    grid.className = "job-info-grid";
    appendInfoRow(grid, translate("metadata.title_label"), job.source_title || job.media_title);
    appendInfoRow(grid, translate("metadata.published_label"), formatLocalDateOnly(job.source_published_date));
    appendInfoRow(grid, translate("metadata.description_label"), job.source_description || job.media_description);
    appendInfoRow(grid, translate("source.url_label"), job.submitted_url);
    appendInfoRow(grid, translate("history.media_type"), job.media_type);
    content.replaceChildren(grid);
  } catch (error) {
    content.textContent = error.message;
  }
}

function formatDuration(milliseconds) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days} ${translate(days === 1 ? "duration.day_one" : "duration.day_many")}`);
  if (hours) parts.push(`${hours} ${translate(hours === 1 ? "duration.hour_one" : "duration.hour_many")}`);
  if (minutes || !parts.length) parts.push(`${minutes} ${translate(minutes === 1 ? "duration.minute_one" : "duration.minute_many")}`);
  return parts.join(" ");
}

async function showJobHistory(jobId) {
  const dialog = $("#jobHistoryViewer");
  const content = $("#jobHistoryContent");
  content.textContent = translate("history.loading_info");
  dialog.showModal();
  try {
    const events = await request(`/jobs/${jobId}/events`);
    const table = document.createElement("table");
    table.className = "job-history-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["history.status", "history.start", "history.duration", "history.result"].forEach((key) => {
      const cell = document.createElement("th");
      cell.textContent = translate(key);
      headRow.appendChild(cell);
    });
    head.appendChild(headRow);
    const body = document.createElement("tbody");
    events.forEach((event, index) => {
      const next = events[index + 1];
      const start = new Date(event.event_at);
      // Use the activity's real end time.  The last activity is often still
      // running, so show its duration up to now instead of leaving the cell
      // empty.  The next activity remains a fallback for older event records.
      const end = event.finished_at
        ? new Date(event.finished_at)
        : (next ? new Date(next.event_at) : new Date());
      const duration = formatDuration(end - start);
      const row = document.createElement("tr");
      const operationStatus = event.operation_type
        ? `${event.operation_type}: ${event.status}`
        : statusLabel(event.status);
      [operationStatus, formatLocalDate(event.event_at), duration, runResultLabel(event.run_status)].forEach((value) => {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
    table.append(head, body);
    content.replaceChildren(table);
  } catch (error) {
    content.textContent = error.message;
  }
}

async function loadHistoryArtifacts(job, parent) {
  const existing = parent.querySelector(".history-artifacts");
  if (existing) {
    existing.remove();
    state.openHistoryArtifacts.delete(job.id);
    return;
  }
  state.openHistoryArtifacts.add(job.id);
  const box = document.createElement("div");
  box.className = "history-artifacts";
  box.textContent = translate("history.loading_results");
  parent.appendChild(box);
  try {
    const artifacts = await request(`/jobs/${job.id}/artifacts`);
    box.replaceChildren();
    box.appendChild(buildArtifactLinks(artifacts, job.id));
  } catch (error) {
    box.textContent = error.message;
    box.classList.add("error");
  }
}

async function retryHistoryJob(jobId, button) {
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = translate("history.retrying");
  try {
    const result = await request(`/jobs/${jobId}/retry`, { method: "POST" });
    if (result.queue_status === "REGISTRATION_ERROR") {
      throw new Error(result.error_message || translate("errors.request"));
    }
    await loadHistory();
  } catch (error) {
    button.disabled = false;
    button.textContent = originalText;
    showErrorOverlay(userError(error));
  }
}

function confirmDeleteJob(job) {
  const dialog = $("#deleteJobConfirm");
  dialog.dataset.jobId = String(job.id);
  $("#deleteJobConfirmMessage").textContent = translate("delete.message").replace("{title}", job.title || `#${job.id}`);
  dialog.showModal();
}

async function deleteConfirmedJob() {
  const dialog = $("#deleteJobConfirm");
  const jobId = Number(dialog.dataset.jobId);
  const button = $("#deleteJobAccept");
  button.disabled = true;
  try {
    await request(`/jobs/${jobId}/delete`, { method: "POST", body: JSON.stringify({ confirm: true }) });
    dialog.close();
    await loadHistory();
  } catch (error) {
    dialog.close();
    showErrorOverlay(userError(error));
  } finally {
    button.disabled = false;
  }
}

async function authRequest(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.csrfToken && String(options.method || "GET").toUpperCase() === "POST") {
    headers["X-CSRF-Token"] = state.csrfToken;
  }
  return fetch(`/api/auth${path}`, { ...options, credentials: "same-origin", headers });
}

async function showLogin() {
  $("#appShell").classList.add("hidden");
  $("#loginView").classList.remove("hidden");
  const response = await authRequest("/google/config");
  const config = response.ok ? await response.json() : { enabled: false };
  if (!config.enabled) {
    $("#loginMessage").textContent = translate("auth.not_configured");
    return;
  }
  const renderGoogle = () => {
    if (!window.google?.accounts?.id) {
      window.setTimeout(renderGoogle, 100);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: config.client_id,
      callback: async ({ credential }) => {
        const login = await authRequest("/google", {
          method: "POST",
          body: JSON.stringify({ id_token: credential }),
        });
        if (!login.ok) {
          $("#loginMessage").textContent = translate("auth.failed");
          return;
        }
        await initializeSession();
      },
    });
    window.google.accounts.id.renderButton($("#googleSignIn"), { theme: "outline", size: "large" });
  };
  renderGoogle();
}

async function initializeSession() {
  const response = await authRequest("/me");
  if (response.status === 401) {
    await showLogin();
    return;
  }
  if (!response.ok) throw new Error(translate("auth.failed"));
  state.user = await response.json();
  state.csrfToken = state.user.csrf_token;
  $("#loginView").classList.add("hidden");
  $("#appShell").classList.remove("hidden");
  $("#sourceCard").classList.toggle("hidden", !isAdmin());
  $("#signedInUser").textContent = `${state.user.display_name} (${state.user.role})`;
  await loadHistory();
}

async function loadHistory() {
  const [jobsResult] = await Promise.allSettled([request("/jobs")]);
  if (jobsResult.status === "rejected") throw jobsResult.reason;
  state.historyJobs = jobsResult.value;
  state.queueStatus = null;
  state.staleHistoryJobIds.clear();
  renderHistory();
  scheduleHistoryPolling();
}

async function refreshActiveHistory() {
  const [jobsResult] = await Promise.allSettled([request("/jobs")]);
  if (jobsResult.status === "fulfilled") {
    state.historyJobs = jobsResult.value;
    state.staleHistoryJobIds.clear();
  } else {
    state.historyJobs.forEach((job) => state.staleHistoryJobIds.add(job.id));
  }
  state.queueStatus = null;
  renderHistory();
  scheduleHistoryPolling();
}

function scheduleHistoryPolling() {
  if (state.historyTimer) window.clearTimeout(state.historyTimer);
  state.historyTimer = window.setTimeout(() => {
    refreshActiveHistory().catch(() => {
      scheduleHistoryPolling();
    });
  }, POLL_INTERVAL_MS);
}

function stopPolling() {
  if (state.pollTimer) window.clearInterval(state.pollTimer);
  state.pollTimer = null;
}

$("#resolveForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#resolveButton");
  const url = $("#sourceUrl").value.trim();
  if (!url) return setMessage("#resolveMessage", translate("errors.url_required"), true);
  setResolveLocked(true);
  button.disabled = true;
  setMessage("#resolveMessage", translate("source.resolving"));
  $("#metadataCard").classList.add("hidden");
  $("#mediaCard").classList.add("hidden");
  try {
    state.resolved = await request("/resolve", { method: "POST", body: JSON.stringify({ url }) });
    renderMetadata(state.resolved);
    renderMediaChoices(state.resolved.media_items || []);
    setMessage("#resolveMessage", translate("source.resolved"));
    if (state.resolved.media_items?.length === 1 && state.resolved.media_items[0].transcription_mode === "ASR") {
      requestAsrApproval(0);
    }
  } catch (error) {
    setMessage("#resolveMessage", "");
    showErrorOverlay(userError(error));
    setResolveLocked(false);
  } finally {
    button.disabled = !state.resolved;
  }
});

$("#jobForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const selected = $("input[name=media]:checked");
  if (!selected || !state.resolved) return;
  const button = $("#createJobButton");
  button.disabled = true;
  setMessage("#jobMessage", translate("media.creating"));
  try {
    const selectedIndex = Number(selected.value);
    const item = state.resolved.media_items[selectedIndex];
    if (item.transcription_mode === "ASR" && !state.approvedAsrMedia.has(selectedIndex)) {
      setMessage("#jobMessage", "");
      requestAsrApproval(selectedIndex);
      return;
    }
    const job = await request("/jobs", {
      method: "POST",
      body: JSON.stringify({
        source_url: state.resolved.source_url,
        confirm: true,
        selected_media: item,
        title: state.resolved.title,
        description: state.resolved.description,
        published_date: state.resolved.published_date,
      }),
    });
    stopPolling();
    resetResolveFlow();
    await loadHistory();
  } catch (error) {
    setMessage("#jobMessage", error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#historyRefreshButton").addEventListener("click", () => {
  loadHistory().catch((error) => setMessage("#historyMessage", error.message, true));
});

$("#clearUrlButton").addEventListener("click", () => {
  if (!$("#clearUrlButton").disabled) resetResolveFlow();
});
$("#cancelMediaButton").addEventListener("click", resetResolveFlow);
$("#missingVttCancel").addEventListener("click", cancelAsrMedia);
$("#missingVttAccept").addEventListener("click", approveAsrMedia);
$("#deleteJobCancel").addEventListener("click", () => $("#deleteJobConfirm").close());
$("#deleteJobAccept").addEventListener("click", deleteConfirmedJob);
$("#logoutButton").addEventListener("click", async () => {
  await authRequest("/logout", { method: "POST", body: "{}" });
  window.location.reload();
});

loadTranslations()
  .then(() => initializeSession())
  .catch((error) => {
    $("#loginView").classList.remove("hidden");
    $("#loginMessage").textContent = error.message;
  });
