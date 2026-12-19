import { inspectRows, type Inspection } from './inspection';

self.onmessage = (event: MessageEvent<Inspection>) => {
  try {
    self.postMessage({ findings: inspectRows(event.data) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
