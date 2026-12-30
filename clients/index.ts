import { cheng } from "./cheng";

export type Client = {
  id: string;
  name: string;
  /** How the client writes. */
  voice: string;
  /** What each part of the blog post has to do. */
  template: string;
};

/** To add a client: copy cheng.ts, edit it, and list it here. */
export const clients: Client[] = [cheng];
export const getClient = (id: string) => clients.find((c) => c.id === id);
