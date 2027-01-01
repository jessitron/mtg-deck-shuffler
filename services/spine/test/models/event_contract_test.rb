require_relative "../test_helper"

class EventContractTest < Minitest::Test
  def test_a_valid_envelope_passes
    Spine::EventContract.validate!(valid_envelope)
  end

  def test_a_sender_claiming_seq_is_rejected
    assert_raises(Spine::EventContract::SpineOwnedField) do
      Spine::EventContract.validate!(valid_envelope("seq" => 1))
    end
  end

  def test_a_sender_claiming_accepted_at_is_rejected
    assert_raises(Spine::EventContract::SpineOwnedField) do
      Spine::EventContract.validate!(valid_envelope("acceptedAt" => "2026-01-01T00:00:00Z"))
    end
  end

  def test_an_envelope_missing_a_required_field_is_rejected
    envelope = valid_envelope
    envelope.delete("origin")

    assert_raises(Spine::EventContract::Violation) do
      Spine::EventContract.validate!(envelope)
    end
  end

  def test_an_unknown_event_name_is_rejected
    assert_raises(Spine::EventContract::UnknownEvent) do
      Spine::EventContract.validate!(valid_envelope("name" => "no.such.event"))
    end
  end

  def test_an_unknown_schema_version_is_rejected
    assert_raises(Spine::EventContract::UnknownEvent) do
      Spine::EventContract.validate!(valid_envelope("schemaVersion" => 99))
    end
  end

  def test_a_v1_card_played_is_rejected_after_the_card_definition_id_break
    envelope = valid_envelope(
      "name" => "card.played", "schemaVersion" => 1,
      "payload" => {
        "card" => { "scryfallId" => "11111111-1111-4111-8111-111111111111", "instanceId" => "instance-1" },
        "face" => "front", "frontImageUrl" => "https://images.example/front.jpg", "backImageUrl" => nil,
        "cardName" => "Lightning Bolt", "owner" => "seat-0000001", "isCommander" => false
      }
    )

    assert_raises(Spine::EventContract::UnknownEvent) do
      Spine::EventContract.validate!(envelope)
    end
  end

  def card_moved(changes = {})
    valid_envelope(
      "name" => "card.moved", "schemaVersion" => 1,
      "payload" => {
        "card" => { "cardDefinitionId" => "11111111-1111-4111-8111-111111111111", "instanceId" => "22222222-2222-4222-8222-222222222222" },
        "owner" => "seat-0000001",
        "from" => { "x" => 1.5, "y" => -2, "zone" => { "kind" => "stack" } },
        "to" => { "x" => 0, "y" => 0, "zone" => nil }
      }.merge(changes)
    )
  end

  def test_a_card_moved_to_no_zone_passes
    Spine::EventContract.validate!(card_moved)
  end

  def test_a_card_moved_that_shows_a_face_or_forgets_its_zone_is_rejected
    [{ "face" => "front" }, { "to" => { "x" => 0, "y" => 0 } }].each do |wrong|
      assert_raises(Spine::EventContract::Violation) { Spine::EventContract.validate!(card_moved(wrong)) }
    end
  end

  def test_taps_raises_and_turns_face_down_pass_and_one_that_shows_a_face_or_forgets_its_zone_is_rejected
    %w[card.tapped card.untapped card.brought-to-front card.turned-face-down].each do |name|
      payload = card_moved["payload"].slice("card", "owner").merge("zone" => nil)
      event = card_moved.merge("name" => name, "payload" => payload)
      Spine::EventContract.validate!(event)
      [payload.merge("face" => "front"), payload.except("zone")].each do |wrong|
        assert_raises(Spine::EventContract::Violation) { Spine::EventContract.validate!(event.merge("payload" => wrong)) }
      end
    end
  end

  def test_transforms_and_turns_face_up_say_which_side_shows
    %w[card.transformed card.turned-face-up].each do |name|
      payload = card_moved["payload"].slice("card", "owner").merge("zone" => nil, "face" => "back")
      event = card_moved.merge("name" => name, "payload" => payload)
      Spine::EventContract.validate!(event)
      [payload.merge("face" => "down"), payload.except("face"), payload.except("zone")].each do |wrong|
        assert_raises(Spine::EventContract::Violation) { Spine::EventContract.validate!(event.merge("payload" => wrong)) }
      end
    end
  end

  def test_a_v1_seat_joined_is_rejected
    assert_raises(Spine::EventContract::UnknownEvent) do
      Spine::EventContract.validate!(valid_envelope("schemaVersion" => 1))
    end
  end

  def test_a_payload_that_does_not_match_its_schema_is_rejected
    assert_raises(Spine::EventContract::Violation) do
      Spine::EventContract.validate!(valid_envelope("payload" => { "name" => "kitchen table" }))
    end
  end

  def test_seat_joined_rejects_an_invalid_game_url
    envelope = valid_envelope("payload" => { "deckName" => "Test Deck", "gameUrl" => "not a URL" })

    assert_raises(Spine::EventContract::Violation) do
      Spine::EventContract.validate!(envelope)
    end
  end

  def test_a_non_object_envelope_is_rejected
    assert_raises(Spine::EventContract::Violation) do
      Spine::EventContract.validate!("not a hash")
    end
  end

  def test_an_initiator_with_session_id_is_accepted
    Spine::EventContract.validate!(valid_envelope("initiator" => { "playerName" => "Jess", "sessionId" => SecureRandom.uuid }))
  end

  def test_an_initiator_with_session_id_and_seat_id_is_accepted
    Spine::EventContract.validate!(
      valid_envelope("initiator" => { "playerName" => "Jess", "seatId" => "abc123", "sessionId" => SecureRandom.uuid })
    )
  end

  def test_an_initiator_missing_session_id_is_still_accepted
    # sessionId is optional: the Spine only
    # passes it through, it never requires it.
    Spine::EventContract.validate!(valid_envelope("initiator" => { "playerName" => "Jess" }))
  end

  def test_an_initiator_with_a_non_string_session_id_is_rejected
    assert_raises(Spine::EventContract::Violation) do
      Spine::EventContract.validate!(valid_envelope("initiator" => { "playerName" => "Jess", "sessionId" => 12345 }))
    end
  end
end
