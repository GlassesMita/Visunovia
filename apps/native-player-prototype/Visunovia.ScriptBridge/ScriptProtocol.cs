using System.Text.Json;
using System.Text.Json.Nodes;

namespace Visunovia.ScriptBridge;

public interface IScriptTransport : IDisposable
{
    string Exchange(string request, TimeSpan timeout);
}

// One outstanding call per session. A late reply can never satisfy a later
// request: all protocol or transport failures retire the channel.
internal sealed class ScriptProtocol(IScriptTransport transport) : IDisposable
{
    int sequence;
    bool closed;

    public JsonObject Call(string method, JsonObject? args = null)
    {
        ObjectDisposedException.ThrowIf(closed, this);
        try
        {
            var request = new JsonObject {
                ["id"] = checked(++sequence), ["method"] = method, ["params"] = args ?? new JsonObject()
            };
            var timeout = TimeSpan.FromSeconds(method == "dispose" ? 1 : 10);
            string line = transport.Exchange(request.ToJsonString(), timeout);
            var options = new JsonDocumentOptions { AllowDuplicateProperties = false };
            if (JsonNode.Parse(line, documentOptions: options) is not JsonObject reply ||
                reply["id"] is not JsonValue id || !id.TryGetValue<int>(out var value) || value != sequence ||
                reply["ok"] is not JsonValue flag || !flag.TryGetValue<bool>(out var ok))
                throw new InvalidDataException("Invalid VNScriptHost reply for " + method);
            if (!ok)
            {
                var detail = (reply["error"] as JsonObject)?["message"]?.ToString() ?? "Script failed";
                throw new InvalidDataException($"VNScript {method}: {detail[..Math.Min(detail.Length, 1024)]}");
            }
            if (reply.ContainsKey("error") || reply["result"] is not JsonObject result)
                throw new InvalidDataException("Invalid VNScriptHost result for " + method);
            return result;
        }
        catch
        {
            Abort();
            throw;
        }
    }

    public void Abort()
    {
        if (closed) return;
        closed = true;
        transport.Dispose();
    }

    public void Dispose()
    {
        if (closed) return;
        try { Call("dispose"); }
        catch (Exception error) { Console.Error.WriteLine("VNScript shutdown: " + error.Message); }
        finally { Abort(); }
    }
}
