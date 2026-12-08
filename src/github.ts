import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// One account's numbers for today, plus its contributions for each of the last 7 days.
export interface AccountStats {
  login: string;
  contributions: number;
  commits: number;
  prsOpened: number;
  prsMerged: number;
  reviews: number;
  issues: number;
  reposCreated: number;
  week: DayCount[];
}

// One bar of the weekly chart.
export interface DayCount {
  date: string;
  count: number;
}

// Thrown when the GitHub CLI has no saved sign-in for an account.
export class SignInError extends Error {}

// PRs and issues you opened, reviews you gave and repos you created, since the start of the week, in one request.
const ACTIVITY_QUERY = `
  query($authored: String!, $reviewed: String!, $login: String!) {
    viewer {
      repositories(first: 20, ownerAffiliations: OWNER, isFork: false, orderBy: { field: CREATED_AT, direction: DESC }) {
        nodes { createdAt }
      }
    }
    authored: search(query: $authored, type: ISSUE, first: 100) {
      nodes {
        __typename
        ... on PullRequest { createdAt mergedAt }
        ... on Issue { createdAt }
      }
    }
    reviewed: search(query: $reviewed, type: ISSUE, first: 100) {
      nodes { ... on PullRequest { reviews(author: $login, first: 50) { nodes { submittedAt } } } }
    }
  }`;

// Shape of GitHub's answer to ACTIVITY_QUERY.
interface ActivityResponse {
  data: {
    viewer: { repositories: { nodes: { createdAt: string }[] } };
    authored: { nodes: { __typename: string; createdAt: string; mergedAt?: string | null }[] };
    reviewed: { nodes: { reviews: { nodes: { submittedAt: string | null }[] } }[] };
  };
  errors?: { message: string }[];
}

// Fetches one account's counts for today and the 6 days before it.
export async function fetchAccountStats(login: string, now: Date): Promise<AccountStats> {
  const token = await getToken(login);
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const since = toLocalIso(weekStart);

  const [commitDates, activity] = await Promise.all([
    fetchCommitDates(token, login, since),
    fetchActivity(token, login, since),
  ]);

  const authored = activity.data.authored.nodes;
  const prs = authored.filter((node) => node.__typename === 'PullRequest');
  const issueDates = authored.filter((node) => node.__typename === 'Issue').map((issue) => issue.createdAt);
  const openedDates = prs.map((pr) => pr.createdAt);
  const mergedDates = prs.flatMap((pr) => (pr.mergedAt ? [pr.mergedAt] : []));
  const reviewDates = activity.data.reviewed.nodes
    .flatMap((pr) => pr.reviews.nodes.map((review) => review.submittedAt))
    .filter((date): date is string => date !== null);
  const repoDates = activity.data.viewer.repositories.nodes.map((repo) => repo.createdAt);

  // The profile's green square counts commits, opened PRs and issues, reviews and new repos (not merges).
  const contributionDates = [...commitDates, ...openedDates, ...issueDates, ...reviewDates, ...repoDates];
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = toDayKey(new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i));
    return { date, count: countOnDay(contributionDates, date) };
  });

  const today = toDayKey(now);
  return {
    login,
    contributions: countOnDay(contributionDates, today),
    commits: countOnDay(commitDates, today),
    prsOpened: countOnDay(openedDates, today),
    prsMerged: countOnDay(mergedDates, today),
    reviews: countOnDay(reviewDates, today),
    issues: countOnDay(issueDates, today),
    reposCreated: countOnDay(repoDates, today),
    week,
  };
}

// Asks the GitHub CLI for the token it saved for this account.
async function getToken(login: string): Promise<string> {
  try {
    const { stdout } = await run('gh', ['auth', 'token', '--hostname', 'github.com', '--user', login]);
    return stdout.trim();
  } catch {
    throw new SignInError(`The GitHub CLI has no sign-in for ${login}`);
  }
}

// Main-branch commits you wrote since `since`: the same commits your profile counts.
async function fetchCommitDates(token: string, login: string, since: string): Promise<string[]> {
  const query = encodeURIComponent(`author:${login} author-date:>=${since}`);
  const response = await fetch(`https://api.github.com/search/commits?q=${query}&per_page=100`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) {
    throw new Error(`Commit search failed (${response.status})`);
  }
  const body = (await response.json()) as { items: { commit: { author: { date: string } } }[] };
  return body.items.map((item) => item.commit.author.date);
}

// Runs ACTIVITY_QUERY for this account.
async function fetchActivity(token: string, login: string, since: string): Promise<ActivityResponse> {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      query: ACTIVITY_QUERY,
      variables: {
        login,
        authored: `author:@me updated:>=${since}`,
        reviewed: `is:pr reviewed-by:@me -author:@me updated:>=${since}`,
      },
    }),
  });
  const body = (await response.json()) as ActivityResponse;
  if (!response.ok || body.errors) {
    throw new Error(body.errors?.[0]?.message ?? `GitHub query failed (${response.status})`);
  }
  return body;
}

// Counts how many timestamps fall on the given local day.
function countOnDay(timestamps: string[], day: string): number {
  return timestamps.filter((timestamp) => toDayKey(new Date(timestamp)) === day).length;
}

// Local calendar day as YYYY-MM-DD.
function toDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Local time with its offset (2026-12-08T00:00:00+08:00), so GitHub uses your day, not UTC's.
function toLocalIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${toDayKey(date)}T${time}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// Two-digit number.
function pad(n: number): string {
  return String(n).padStart(2, '0');
}
