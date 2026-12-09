using FluentValidation;

namespace Tiendaza.Api.Modules.Catalog.Endpoints;

internal sealed class UpdateProductRequestValidator : AbstractValidator<UpdateProductRequest>
{
    public UpdateProductRequestValidator()
    {
        RuleFor(r => r.Price).GreaterThan(0).LessThanOrEqualTo(1_000_000);
        RuleFor(r => r.Stock).GreaterThanOrEqualTo(0).LessThanOrEqualTo(1_000_000);
    }
}
