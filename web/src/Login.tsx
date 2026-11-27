import React, { useState } from "react";
import { api, ApiError } from "./api";

export function Login({ onDone }: { onDone: () => void }) {
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api.login(email.trim(), password);
			onDone();
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Cannot reach the server");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="center">
			<form className="login" onSubmit={submit}>
				<h1>Meeting Composer</h1>
				<p className="muted">Log in with the account you use in the Obsidian plugin.</p>
				<label>
					E-mail
					<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required autoFocus />
				</label>
				<label>
					Password
					<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
				</label>
				{error && <p className="error">{error}</p>}
				<button type="submit" className="primary" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>
				<p className="muted small">New here? Create your account from the plugin settings (Sync server) with an invite code.</p>
			</form>
		</div>
	);
}
