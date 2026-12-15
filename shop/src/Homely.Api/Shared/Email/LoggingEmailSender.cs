namespace Tiendaza.Api.Shared.Email;

/// <summary>
/// Development sender: writes the message to the log instead of sending it. It exists so
/// that email confirmation and password reset are testable from the first run, rather
/// than being the two flows nobody wires up until production.
/// </summary>
public sealed class LoggingEmailSender(ILogger<LoggingEmailSender> logger) : IEmailSender
{
    public Task SendAsync(string to, string subject, string htmlBody, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Email to {Recipient} | {Subject}\n{Body}", to, subject, htmlBody);
        return Task.CompletedTask;
    }
}