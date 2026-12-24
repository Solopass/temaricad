// File ▸ Ask Where to Save Each Time. Off unless the user turns it on: new files then go to a folder by themselves.
const KEY = "temaricad.askWhere";

export function asksWhere(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAsksWhere(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage blocked: the setting stays off */
  }
}
