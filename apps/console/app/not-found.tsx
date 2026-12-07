import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="centered">
      <div className="card narrow">
        <h1>Not found</h1>
        <p className="muted">This page does not exist, or it belongs to another client organisation.</p>
        <Link className="button" href="/overview">Back to overview</Link>
      </div>
    </main>
  );
}
