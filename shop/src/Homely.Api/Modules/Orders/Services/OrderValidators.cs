using FluentValidation;

namespace Tiendaza.Api.Modules.Orders.Services;

internal sealed class CheckoutRequestValidator : AbstractValidator<CheckoutRequest>
{
    public CheckoutRequestValidator()
    {
        RuleFor(r => r.Email).NotEmpty().EmailAddress().MaximumLength(256);
        RuleFor(r => r.Name).NotEmpty().MaximumLength(200);
        RuleFor(r => r.Line1).NotEmpty().MaximumLength(300);
        RuleFor(r => r.PostalCode).NotEmpty().Matches(@"^\d{3} ?\d{2}$").WithMessage("A Swedish postal code, e.g. 113 51.");
        RuleFor(r => r.City).NotEmpty().MaximumLength(120);

        // A cart is small. Limits like these are what stop one request from locking a
        // thousand product rows.
        RuleFor(r => r.Lines).Cascade(CascadeMode.Stop).NotEmpty().Must(l => l.Count <= 20).WithMessage("At most 20 different products per order.");
        RuleForEach(r => r.Lines).ChildRules(line =>
        {
            line.RuleFor(l => l.ProductId).NotEmpty();
            line.RuleFor(l => l.Quantity).InclusiveBetween(1, 10);
        });
    }
}

internal sealed class ShipRequestValidator : AbstractValidator<ShipRequest>
{
    public ShipRequestValidator() =>
        RuleFor(r => r.TrackingNumber).NotEmpty().MaximumLength(64).Matches("^[A-Za-z0-9-]+$");
}

internal sealed class RefundRequestValidator : AbstractValidator<RefundRequest>
{
    public RefundRequestValidator()
    {
        RuleFor(r => r.Amount).GreaterThan(0).LessThanOrEqualTo(100_000).PrecisionScale(10, 2, ignoreTrailingZeros: true);
        RuleFor(r => r.Reason).NotEmpty().MinimumLength(3).MaximumLength(300);
    }
}

internal sealed class SendEmailRequestValidator : AbstractValidator<SendEmailRequest>
{
    public SendEmailRequestValidator()
    {
        RuleFor(r => r.Subject).NotEmpty().MaximumLength(200);
        RuleFor(r => r.Body).NotEmpty().MaximumLength(5000);
    }
}

internal sealed class ReviewRequestValidator : AbstractValidator<ReviewRequest>
{
    public ReviewRequestValidator()
    {
        RuleFor(r => r.Rating).InclusiveBetween(1, 5);
        RuleFor(r => r.Comment).MaximumLength(1000);
        RuleFor(r => r.Token).NotEmpty().MaximumLength(100);
    }
}
