export type MessagePost = {
  id: string;
  user_id: string;
  channel_id: string;
  message: string;
  create_at: number;
  props?: Record<string, unknown>;
  channel_type?: string;
};
/** A native websocket subscription is the input edge. It does not synthesize
 * messages from an operator's copy of the REST response. */
export async function subscribeMessages(base: string, token: string, receive: (post: MessagePost) => void) {
  const endpoint = new URL('/api/v4/websocket', base);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(endpoint),
    ready = Promise.withResolvers<void>();
  let authenticated = false;
  const seen = new Set<string>();
  const timer = setTimeout(() => ready.reject(Error('Mattermost websocket authentication timed out')), 10_000);
  socket.addEventListener('open', () =>
    socket.send(JSON.stringify({ seq: 1, action: 'authentication_challenge', data: { token } })),
  );
  socket.addEventListener('error', () => ready.reject(Error('Mattermost websocket failed')));
  socket.addEventListener('message', (event) => {
    const frame = JSON.parse(String(event.data)) as {
      seq_reply?: number;
      status?: string;
      event?: string;
      data?: { post?: string; channel_type?: string };
    };
    if (frame.seq_reply === 1) {
      if (frame.status !== 'OK') ready.reject(Error('Mattermost websocket authorization denied'));
      else {
        authenticated = true;
        clearTimeout(timer);
        ready.resolve();
      }
    }
    if (authenticated && frame.event === 'posted' && frame.data?.post) {
      const post = JSON.parse(frame.data.post) as MessagePost;
      post.channel_type = frame.data.channel_type;
      if (!seen.has(post.id)) {
        seen.add(post.id);
        receive(post);
      }
    }
  });
  try {
    await ready.promise;
  } catch (error) {
    clearTimeout(timer);
    socket.close();
    throw error;
  }
  return {
    close() {
      socket.close();
    },
    seen,
  };
}
