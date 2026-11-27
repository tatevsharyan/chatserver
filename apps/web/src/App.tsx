import { useQuery } from '@tanstack/react-query';
import { HealthResponse } from '@chat/shared';

async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/health');
  if (!res.ok) throw new Error(`health ${res.status}`);
  return HealthResponse.parse(await res.json());
}

export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth });

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>Chat</h1>
      <p>Server: {health.isPending ? 'checking…' : health.isError ? 'unreachable' : 'ok'}</p>
    </main>
  );
}
