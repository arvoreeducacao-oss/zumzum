export const EXTENSION_READY_SNIPPET =
  'window.addEventListener("message",function(e){if(e.source===window&&e.origin===window.location.origin&&e.data&&e.data.type==="aveia-extension-ready"){window.aveiaExtensionReady=true}});';
