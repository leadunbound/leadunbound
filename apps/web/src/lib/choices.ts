/**
 * What the provider and source cards say. Availability is what this version really does: it matches the
 * gates in @osp/shared, which the unit test compares. Change both together.
 */
export interface CardChoice {
  value: string;
  title: string;
  purpose: string;
  needs: string;
  availability: string;
}

const VENDOR = { needs: 'Needs: an API key from the vendor.', availability: 'Cannot be enabled yet: real provider keys are not permitted. Not validated live.' };

export const PROVIDER_CHOICES: readonly CardChoice[] = [
  { value: 'openai', title: 'OpenAI', purpose: 'Hosted models from OpenAI.', ...VENDOR },
  { value: 'anthropic', title: 'Anthropic', purpose: 'Hosted models from Anthropic.', ...VENDOR },
  { value: 'openrouter', title: 'OpenRouter', purpose: 'Many hosted models through one account.', ...VENDOR },
  { value: 'xai', title: 'xAI', purpose: 'Hosted models from xAI.', ...VENDOR },
  { value: 'ollama', title: 'Ollama', purpose: 'Models on your own machine or network.', needs: 'Needs: an endpoint the server operator approved.', availability: 'Not validated live. A remote endpoint with a key cannot be enabled yet.' },
  { value: 'openai_compatible', title: 'OpenAI-compatible', purpose: 'A server you run that speaks the OpenAI API.', needs: 'Needs: an endpoint the server operator approved.', availability: 'Not validated live. A remote endpoint with a key cannot be enabled yet.' },
];

export const SOURCE_CHOICES: readonly CardChoice[] = [
  { value: 'manual', title: 'Manual list', purpose: 'Records that people enter or import.', needs: 'Needs: a name.', availability: 'Works now. Nothing is fetched.' },
  { value: 'website', title: 'Website', purpose: 'A public web page to watch.', needs: 'Needs: a name, a recorded terms review, then switching on.', availability: 'Fetching is not available yet.' },
  { value: 'rss', title: 'RSS or Atom feed', purpose: 'Items published in a feed.', needs: 'Needs: the feed address, a recorded terms review, then switching on.', availability: 'Live fetching is disabled in this version.' },
  { value: 'ted', title: 'TED tenders', purpose: 'Public tender notices of the European Union.', needs: 'Needs: a recorded terms review, switching on, and a search query on the agent.', availability: 'Live fetching is off unless the server operator enables it.' },
  { value: 'webhook', title: 'Webhook', purpose: 'Records sent by your own systems.', needs: 'Needs: a secret, issued after adding.', availability: 'Receives signed events. Nothing is fetched.' },
];
