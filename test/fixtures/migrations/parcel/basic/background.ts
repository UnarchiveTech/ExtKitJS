chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  reply({ ok: true, echo: message });
});
