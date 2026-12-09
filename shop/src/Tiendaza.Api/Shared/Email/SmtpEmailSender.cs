using System.Net.Mail;

namespace Tiendaza.Api.Shared.Email;

/// <summary>
/// Sends real email over SMTP. In development it points at Mailpit (docker compose), which
/// catches every message and shows it at http://localhost:8025: nothing reaches a real inbox.
/// </summary>
public sealed class SmtpEmailSender(IConfiguration configuration, ILogger<SmtpEmailSender> logger) : IEmailSender
{
    public async Task SendAsync(string to, string subject, string htmlBody, CancellationToken cancellationToken = default)
    {
        using var client = new SmtpClient(configuration["Email:SmtpHost"], configuration.GetValue("Email:SmtpPort", 25));
        using var message = new MailMessage(configuration["Email:From"] ?? "hej@tiendaza.se", to, subject, htmlBody) { IsBodyHtml = true };

        await client.SendMailAsync(message, cancellationToken);
        logger.LogInformation("Email sent to {Recipient}: {Subject}", to, subject);
    }
}
