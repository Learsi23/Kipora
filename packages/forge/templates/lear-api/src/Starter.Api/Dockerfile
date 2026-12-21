# Build stage: the SDK never ships in the final image.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# Restore first, as its own layer, so a code-only change does not re-download packages.
COPY ["Directory.Build.props", "global.json", "./"]
COPY ["src/Starter.Api/Starter.Api.csproj", "src/Starter.Api/"]
RUN dotnet restore "src/Starter.Api/Starter.Api.csproj"

COPY . .
RUN dotnet publish "src/Starter.Api/Starter.Api.csproj" \
    -c Release -o /app/publish --no-restore /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app

# The Data Protection key ring lives on a volume mounted here. The folder is created now,
# owned by the app user, so that a new Docker volume inherits an owner the app can write as.
RUN mkdir -p /keys && chown $APP_UID:$APP_UID /keys
ENV DataProtection__KeysPath=/keys

# Runs as the image's non-root user: a container process that cannot write outside its
# own directories is a much smaller prize if the app is compromised.
USER $APP_UID

COPY --from=build /app/publish .

ENV ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080

ENTRYPOINT ["dotnet", "Starter.Api.dll"]
