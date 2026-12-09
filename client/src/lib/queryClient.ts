import { QueryClient, QueryFunction } from "@tanstack/react-query";

/**
 * Turn a failed response into a readable Error (using the server's "message" when there is one).
 * When `signOutOn401` is true (used for things the person did on purpose, like sending a message)
 * and the server says we are no longer signed in (for example the temporary server memory was
 * reset), clear the signed-in user so the app sends the person back to the login page.
 */
export async function throwIfResNotOk(res: Response, signOutOn401 = false) {
  if (res.ok) return;
  let message = res.statusText || `Request failed (${res.status})`;
  try {
    const raw = await res.text();
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.message) message = String(parsed.message);
    } catch {
      if (raw && raw.length < 200) message = raw;
    }
  } catch {
    /* keep the default message */
  }
  if (signOutOn401 && res.status === 401 && !/\/api\/(login|user|admin\/register|register)$/.test(new URL(res.url, window.location.origin).pathname)) {
    queryClient.setQueryData(["/api/user"], null);
    message = "Your session ended (the server restarted). Please sign in again.";
  }
  throw new Error(message);
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res, method.toUpperCase() !== "GET");
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(queryKey[0] as string, {
      credentials: "include", // Make sure credentials are included for all queries
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});