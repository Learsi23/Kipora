using FluentValidation;

namespace Tiendaza.Api.Shared.Validation;

/// <summary>
/// Validates the request body of a minimal API endpoint and returns a
/// ValidationProblemDetails before the handler runs. Attached with
/// <c>.WithValidation&lt;T&gt;()</c> so validation is visible at the route definition.
/// </summary>
public sealed class ValidationEndpointFilter<TRequest>(IValidator<TRequest> validator) : IEndpointFilter
    where TRequest : class
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var request = context.Arguments.OfType<TRequest>().FirstOrDefault();

        if (request is null)
        {
            return await next(context);
        }

        var result = await validator.ValidateAsync(request, context.HttpContext.RequestAborted);

        if (result.IsValid)
        {
            return await next(context);
        }

        return TypedResults.ValidationProblem(result.ToDictionary());
    }
}

public static class ValidationFilterExtensions
{
    public static RouteHandlerBuilder WithValidation<TRequest>(this RouteHandlerBuilder builder)
        where TRequest : class =>
        builder
            .AddEndpointFilter<ValidationEndpointFilter<TRequest>>()
            .ProducesValidationProblem();
}