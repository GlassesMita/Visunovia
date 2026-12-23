using Visunovia.Playback.Contracts;

namespace Visunovia.ScriptBridge;

// The story only supplies copied event state and receives a validated list of
// actions. Process selection, consent and reset belong to the player, not the game.
public interface IScriptRuntime : IDisposable
{
    bool Authorize();
    ScriptCommands Invoke(ScriptInvocation invocation);
    void Reset();
}

public sealed class ScriptFailureException(Exception cause)
    : Exception("脚本执行失败，已停止脚本宿主并返回标题。", cause);

public sealed class ScriptRuntime(Func<bool> requestConsent, Func<ScriptBundle> readBundle,
    Func<IScriptTransport> startHost) : IScriptRuntime
{
    ScriptSession? session;
    bool approved, disposed;

    public bool Authorize()
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        return approved || (approved = requestConsent());
    }

    public ScriptCommands Invoke(ScriptInvocation invocation)
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        if (!approved) throw new InvalidOperationException("VNScript execution requires approval.");
        try
        {
            if (session == null)
            {
                var bundle = readBundle();
                session = new ScriptSession(bundle, startHost());
            }
            return session.Invoke(invocation);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            // Do not retry a callback that may already have produced side effects.
            approved = false;
            session?.Abort();
            session = null;
            throw new ScriptFailureException(ex);
        }
    }

    public void Reset()
    {
        session?.Dispose();
        session = null;
    }

    public void Dispose()
    {
        disposed = true;
        approved = false;
        Reset();
    }
}
