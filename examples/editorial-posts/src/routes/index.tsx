import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { Post, PostHomeTimeline } from '../application';

const timeline = PostHomeTimeline({ limit: 20 });

export const Route = createFileRoute('/')({
  loader: () => timeline.snapshot(),
  component: EditorialTimelinePage,
});

function EditorialTimelinePage() {
  const posts = timeline.useQuery();
  const submitPost = Post.create.useMutation();
  const [body, setBody] = useState('');

  return (
    <main>
      <h1>Editorial Posts</h1>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const trimmed = body.trim();
          if (!trimmed) return;
          await submitPost({
            id: crypto.randomUUID(),
            body: trimmed,
          });
          setBody('');
        }}
      >
        <textarea
          aria-label="Draft post body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write a draft for editorial review..."
        />
        <button type="submit" disabled={submitPost.pending || body.trim().length === 0}>
          {submitPost.pending ? 'Submitting…' : 'Submit for review'}
        </button>
        {submitPost.error ? <p role="alert">{submitPost.error.message}</p> : null}
      </form>

      <section aria-label="Published timeline">
        <h2>Live Timeline ({posts.stale ? 'reconnecting' : 'live'})</h2>
        {posts.error ? <p role="alert">{posts.error.message}</p> : null}
        <ul>
          {(posts.data ?? []).map((entry) => (
            <li key={entry.id}>
              <p>{entry.body}</p>
              <time dateTime={entry.publishedAt}>{entry.publishedAt}</time>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
